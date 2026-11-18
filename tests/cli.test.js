import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { startServer, readFixture, articleHtml } from './helpers.js'
import { openDatabase, closeDatabase } from '../src/db/database.js'
import { addInvestigation, markUnfinishedInterrupted } from '../src/db/investigationStore.js'
import { createInvestigation, INVESTIGATION_STATUS } from '../src/models/investigation.js'

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js')

let server
let tempDir

before(async () => {
  server = await startServer({
    '/news/bridge-vote': { body: readFixture('article.html') },
    '/parked': { body: readFixture('not-article.html') }
  })
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimtrace-cli-test-'))
})

after(async () => {
  await server.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

// Runs `node src/cli.js ...args` and resolves with { code, stdout, stderr }.
// The cache and the database always point at a temporary folder, so tests never
// touch .cache/ or data/ (tests about saving pass their own CLAIMTRACE_DB).
// node:sqlite's experimental warning is turned off, as in the npm scripts.
// Every page comes from one local server, so the 1 s wait between requests
// to the same host is turned off (CLAIMTRACE_MIN_DELAY_MS=0) unless env says otherwise.
function runCli (args, env = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
      env: { ...process.env, CLAIMTRACE_CACHE_DIR: path.join(tempDir, 'cache'), CLAIMTRACE_DB: path.join(tempDir, 'default.db'), CLAIMTRACE_MIN_DELAY_MS: '0', ...env }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

test('processes an article end to end', async () => {
  const { code, stdout } = await runCli([server.url('/news/bridge-vote')])

  assert.equal(code, 0)
  assert.match(stdout, /Title: +City council approves new bridge/)
  assert.match(stdout, /according to meeting minutes {2}\[external\]/)
  // Served from 127.0.0.1 here, so the link to www.example.com/news/bridge-vote
  // counts as another site instead of samePage: 4 links kept instead of 3
  assert.match(stdout, /Done: 1 of 1 articles processed, 4 source links found/)
})

test('reports pages it can\'t use and keeps going', async () => {
  const { code, stdout } = await runCli([server.url('/parked'), server.url('/missing'), server.url('/news/bridge-vote')])

  assert.equal(code, 0)
  assert.match(stdout, /Skipped: no article body found/)
  assert.match(stdout, /Skipped: Response failed: 404 Not Found/)
  assert.match(stdout, /Done: 1 of 3 articles processed/)
})

test('--file reads urls, ignoring blank lines and # comments', async () => {
  const file = path.join(tempDir, 'urls.txt')
  fs.writeFileSync(file, `# sample list\n\n${server.url('/news/bridge-vote')}\n   \n# ${server.url('/parked')}\n`)

  const { code, stdout } = await runCli(['--file', file])
  assert.equal(code, 0)
  assert.match(stdout, /Done: 1 of 1 articles processed/)
})

test('--cache reuses saved pages even when the site is gone', async () => {
  const cacheServer = await startServer({ '/news/bridge-vote': { body: readFixture('article.html') } })
  const url = cacheServer.url('/news/bridge-vote')

  const first = await runCli(['--cache', url])
  assert.match(first.stdout, /Done: 1 of 1 articles processed/)

  await cacheServer.close()

  const second = await runCli(['--cache', url])
  assert.equal(second.code, 0)
  assert.match(second.stdout, /Done: 1 of 1 articles processed/)

  const withoutCache = await runCli([url])
  assert.match(withoutCache.stdout, /Skipped: Fetch failed/)
})

test('--help prints usage and exits 0', async () => {
  const { code, stdout } = await runCli(['--help'])
  assert.equal(code, 0)
  assert.match(stdout, /^Usage:/)
})

test('no urls prints usage and exits 1', async () => {
  const { code, stderr } = await runCli([])
  assert.equal(code, 1)
  assert.match(stderr, /^Usage:/)
})

test('unknown options and missing files exit 1 with a message', async () => {
  const unknown = await runCli(['--bogus'])
  assert.equal(unknown.code, 1)
  assert.match(unknown.stderr, /Unknown option '--bogus'/)

  const missing = await runCli(['--file', path.join(tempDir, 'does-not-exist.txt')])
  assert.equal(missing.code, 1)
  assert.match(missing.stderr, /Could not read url file/)
})

/*************************************************************
Crawl mode (--depth)
A small site on the test server:
  /crawl/start -> /crawl/b, /crawl/c, /crawl/missing (404)
  /crawl/b     -> /crawl/start, /crawl/d
*************************************************************/
async function startCrawlSite () {
  const routes = {}
  const site = await startServer(routes)
  routes['/crawl/start'] = { body: articleHtml('Start', [site.url('/crawl/b'), site.url('/crawl/c'), site.url('/crawl/missing')]) }
  routes['/crawl/b'] = { body: articleHtml('B', [site.url('/crawl/start'), site.url('/crawl/d')]) }
  routes['/crawl/c'] = { body: articleHtml('C') }
  routes['/crawl/d'] = { body: articleHtml('D') }
  site.routes = routes // so a test can add a route, like /robots.txt
  return site
}

test('--depth crawls from the url and prints every page by depth', async () => {
  const site = await startCrawlSite()
  const { code, stdout, stderr } = await runCli(['--depth', '1', site.url('/crawl/start')])
  await site.close()

  assert.equal(code, 0)
  assert.match(stdout, new RegExp(`Crawl: ${site.url('/crawl/start')}`))
  assert.match(stdout, /Status: +done, 4 pages in [\d.]+s \(4 fetched, 0\.0s waiting between requests, depth 1, cap 25\)/)
  assert.match(stdout, /Stopped: +every page within depth 1 was visited/)
  assert.match(stdout, /Links: +3 between these pages/)
  assert.match(stdout, /Depth 0\n +1\. \[ok\] Start/)
  assert.match(stdout, /Depth 1\n +2\. \[ok\] B/)
  assert.match(stdout, /from #1 "see source 1"/)
  assert.match(stdout, /\[failed\] .*\/crawl\/missing\n +Response failed: 404 Not Found/)
  assert.doesNotMatch(stdout, /\/crawl\/d/, 'd is at depth 2')

  // progress goes to stderr, one line per fetch
  assert.match(stderr, /^\[ 1\/25\] depth 0  ok /m)
  assert.equal(stderr.trim().split('\n').length, 4)
})

test('--depth follows the site\'s robots.txt, reading it once', async () => {
  const site = await startCrawlSite()
  site.routes['/robots.txt'] = { headers: { 'Content-Type': 'text/plain' }, body: 'User-agent: *\nDisallow: /crawl/c' }
  const { code, stdout, stderr } = await runCli(['--depth', '1', site.url('/crawl/start')])
  await site.close()

  const paths = site.requests.map(request => request.url)
  assert.equal(code, 0)
  assert.deepEqual(paths.filter(path => path === '/robots.txt'), ['/robots.txt'])
  assert.ok(!paths.includes('/crawl/c'), '/crawl/c is never requested')
  assert.match(stdout, /\[blockedByRobots\] .*\/crawl\/c\n +Blocked by robots\.txt \(Disallow: \/crawl\/c\), not fetched/)
  assert.match(stdout, /Skipped: +1 blocked by robots\.txt/)
  assert.match(stdout, /\(3 fetched, [\d.]+s waiting between requests, depth 1, cap 25\)/)
  assert.match(stderr, /^\[ -\/25\] depth 1  blockedByRobots .*\/crawl\/c$/m)
})

test('--depth waits between requests to the same site', async () => {
  const site = await startCrawlSite()
  const started = []
  for (const path of ['/crawl/start', '/crawl/b']) {
    const body = site.routes[path].body
    site.routes[path] = (req, res) => {
      started.push(performance.now())
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(body)
    }
  }
  // the real 1 s wait; --max-pages 2 keeps it to one wait
  const { code } = await runCli(['--depth', '1', '--max-pages', '2', site.url('/crawl/start')], { CLAIMTRACE_MIN_DELAY_MS: '1000' })
  await site.close()

  assert.equal(code, 0)
  assert.equal(started.length, 2)
  assert.ok(started[1] - started[0] >= 950, `${Math.round(started[1] - started[0])} ms between requests`)
})

test('a bad CLAIMTRACE_MIN_DELAY_MS exits 1 with a message', async () => {
  const { code, stderr } = await runCli(['--depth', '1', 'https://a.example/'], { CLAIMTRACE_MIN_DELAY_MS: 'fast' })
  assert.equal(code, 1)
  assert.match(stderr, /CLAIMTRACE_MIN_DELAY_MS must be a whole number 0 or more/)
})

test('--json saves the crawl as a JSON file, and still prints the report', async () => {
  const site = await startCrawlSite()
  const file = path.join(tempDir, 'crawl.json')
  fs.writeFileSync(file, 'an old file to replace')
  const { code, stdout } = await runCli(['--depth', '1', '--json', file, site.url('/crawl/start')])
  await site.close()

  assert.equal(code, 0)
  assert.match(stdout, /Status: +done, 4 pages/)
  assert.match(stdout, new RegExp(`Saved: +${file}`))

  const saved = JSON.parse(fs.readFileSync(file, 'utf-8'))
  assert.deepEqual(Object.keys(saved), ['investigation', 'pages', 'links'])
  assert.equal(saved.investigation.startUrl, site.url('/crawl/start'))
  assert.equal(saved.investigation.status, 'done')
  assert.equal(saved.investigation.pagesFetched, 4)
  assert.deepEqual(saved.pages.map(page => [page.url.replace(/^.*\/crawl/, ''), page.fetchStatus]), [
    ['/start', 'ok'], ['/b', 'ok'], ['/c', 'ok'], ['/missing', 'failed']
  ])
  assert.equal(saved.links.length, 3)
})

test('--json saves a failed crawl too', async () => {
  const site = await startCrawlSite()
  const file = path.join(tempDir, 'failed.json')
  const { code } = await runCli(['--depth', '1', '--json', file, site.url('/crawl/missing')])
  await site.close()

  assert.equal(code, 0)
  const saved = JSON.parse(fs.readFileSync(file, 'utf-8'))
  assert.equal(saved.investigation.status, 'failed')
  assert.equal(saved.pages[0].error, 'Response failed: 404 Not Found')
})

test('--json takes one url, and nothing is fetched if there are more', async () => {
  const site = await startCrawlSite()
  const file = path.join(tempDir, 'two.json')
  const { code, stderr } = await runCli(['--depth', '1', '--json', file, site.url('/crawl/start'), site.url('/crawl/b')])
  await site.close()

  assert.equal(code, 1)
  assert.match(stderr, /--json saves one crawl, so it takes one url \(got 2\)/)
  assert.deepEqual(site.requests, [])
  assert.ok(!fs.existsSync(file))
})

test('--json into a folder that doesn\'t exist prints the report, then exits 1', async () => {
  const site = await startCrawlSite()
  const file = path.join(tempDir, 'no-such-folder', 'crawl.json')
  const { code, stdout, stderr } = await runCli(['--depth', '1', '--json', file, site.url('/crawl/start')])
  await site.close()

  assert.equal(code, 1)
  assert.match(stdout, /Status: +done, 4 pages/)
  assert.match(stderr, /Could not write --json file: ENOENT/)
})

test('--json without --depth exits 1', async () => {
  const { code, stderr } = await runCli(['--json', path.join(tempDir, 'x.json'), 'https://a.example/'])
  assert.equal(code, 1)
  assert.match(stderr, /--json only applies to crawls/)
})

test('--max-pages caps the crawl and reports what was left', async () => {
  const site = await startCrawlSite()
  const { code, stdout } = await runCli(['--depth', '2', '--max-pages', '2', site.url('/crawl/start')])
  await site.close()

  assert.equal(code, 0)
  assert.match(stdout, /2 pages in .*\(2 fetched, .*, depth 2, cap 2\)/)
  assert.match(stdout, /Stopped: +page cap reached, 3 pages found but not visited/)
})

test('a crawl whose start page fails says so', async () => {
  const site = await startCrawlSite()
  const { code, stdout } = await runCli(['--depth', '1', site.url('/crawl/missing')])
  await site.close()

  assert.equal(code, 0)
  assert.match(stdout, /Status: +failed, 1 page in/)
  assert.match(stdout, /Stopped: +the start page couldn't be fetched \(Response failed: 404 Not Found\)/)
  assert.doesNotMatch(stdout, /every page within depth/)
})

test('bad --depth and --max-pages values exit 1 with a message', async () => {
  for (const args of [['--depth', 'two'], ['--depth=-1'], ['--depth', '1', '--max-pages', '0'], ['--depth', '1.5']]) {
    const { code, stderr } = await runCli([...args, 'https://a.example/'])
    assert.equal(code, 1, args.join(' '))
    assert.match(stderr, /must be a whole number/, args.join(' '))
  }
})

test('--max-pages without --depth exits 1', async () => {
  const { code, stderr } = await runCli(['--max-pages', '5', 'https://a.example/'])
  assert.equal(code, 1)
  assert.match(stderr, /--max-pages only applies to crawls/)
})


/*************************************************************
Saved investigations (--save, --list, --show)
Each test uses its own database file in the temporary folder.
*************************************************************/
function databaseEnv (name) {
  return { CLAIMTRACE_DB: path.join(tempDir, `${name}.db`) }
}

test('--save saves the crawl, and --show prints the same report in a later run', async () => {
  const env = databaseEnv('save-and-show')
  const site = await startCrawlSite()
  const crawled = await runCli(['--depth', '1', '--save', site.url('/crawl/start')], env)
  await site.close() // the site is gone: --show can't be fetching anything

  assert.equal(crawled.code, 0)
  assert.match(crawled.stdout, /Saved: +investigation 1 \(show it again with --show 1\)/)

  const shown = await runCli(['--show', '1'], env)
  assert.equal(shown.code, 0)
  assert.match(shown.stdout, /^Saved investigation 1, crawled \d{4}-\d\d-\d\d \d\d:\d\d UTC\n/)
  const report = crawled.stdout.slice(0, crawled.stdout.indexOf('Saved:'))
  assert.equal(shown.stdout.slice(shown.stdout.indexOf('====')), report)
})

test('--list says how to save when nothing is saved, then lists each saved crawl, newest first', async () => {
  const env = databaseEnv('list')
  const empty = await runCli(['--list'], env)
  assert.equal(empty.code, 0)
  assert.match(empty.stdout, /No saved investigations yet\. Save a crawl with: npm run crawl -- --save <url>/)

  // --save with two urls saves two investigations
  const site = await startCrawlSite()
  const saved = await runCli(['--depth', '1', '--save', site.url('/crawl/start'), site.url('/crawl/missing')], env)
  await site.close()
  assert.equal(saved.code, 0)
  assert.match(saved.stdout, /Saved: +investigation 1 [\s\S]*Saved: +investigation 2 /)

  const { code, stdout } = await runCli(['--list'], env)
  assert.equal(code, 0)
  assert.match(stdout, /^ +ID +Started \(UTC\) +Status +Depth +Pages +Title$/m)
  assert.match(stdout, new RegExp([
    String.raw`^ +2  \d{4}-\d\d-\d\d \d\d:\d\d  failed +1 +1  \(no title\)`,
    String.raw` +http://127\.0\.0\.1:\d+/crawl/missing`,
    String.raw` +1  \d{4}-\d\d-\d\d \d\d:\d\d  done +1 +4  Start`,
    String.raw` +http://127\.0\.0\.1:\d+/crawl/start$`
  ].join('\n'), 'm'))
  assert.match(stdout, /2 saved investigations\. Show one again with: npm start -- --show <id>/)
})

test('--show with --json writes the saved crawl: the crawl\'s --json file plus the investigation id', async () => {
  const env = databaseEnv('show-json')
  const original = path.join(tempDir, 'original.json')
  const exported = path.join(tempDir, 'exported.json')
  const site = await startCrawlSite()
  await runCli(['--depth', '1', '--save', '--json', original, site.url('/crawl/start')], env)
  await site.close()

  const { code, stdout } = await runCli(['--show', '1', '--json', exported], env)
  assert.equal(code, 0)
  assert.match(stdout, new RegExp(`Saved: +${exported}`))

  const crawlFile = JSON.parse(fs.readFileSync(original, 'utf-8'))
  assert.deepEqual(JSON.parse(fs.readFileSync(exported, 'utf-8')), { ...crawlFile, investigation: { id: 1, ...crawlFile.investigation } })
})

test('--show with an id that isn\'t saved, or isn\'t a number, exits 1 with a message', async () => {
  const env = databaseEnv('show-bad-id')

  const unknown = await runCli(['--show', '7'], env)
  assert.equal(unknown.code, 1)
  assert.match(unknown.stderr, /No saved investigation with id 7 \(see --list\)/)

  for (const id of ['abc', '0', '-1']) {
    const { code, stderr } = await runCli([`--show=${id}`], env)
    assert.equal(code, 1, id)
    assert.match(stderr, new RegExp(`--show must be a whole number 1 or more, got "${id}"`), id)
  }
})

test('--show of an investigation that hasn\'t finished exits 1 without a report or a --json file', async () => {
  const env = databaseEnv('show-unfinished')
  const db = await openDatabase(env.CLAIMTRACE_DB)
  for (const status of [INVESTIGATION_STATUS.QUEUED, INVESTIGATION_STATUS.RUNNING]) {
    await addInvestigation(db, createInvestigation({ startUrl: 'https://a.example/start', maxDepth: 2, maxPages: 25, timeLimitMs: 90_000, status }))
  }
  await closeDatabase(db)

  const exported = path.join(tempDir, 'unfinished.json')
  for (const [id, status] of [[1, 'queued'], [2, 'running']]) {
    const { code, stdout, stderr } = await runCli(['--show', String(id), '--json', exported], env)
    assert.equal(code, 1, status)
    assert.match(stderr, new RegExp(`Investigation ${id} hasn't finished yet \\(status ${status}\\), so there's nothing to show`))
    assert.equal(stdout, '')
  }
  assert.equal(fs.existsSync(exported), false)

  // --list shows them, with no title or pages yet
  const listed = await runCli(['--list'], env)
  assert.match(listed.stdout, /^ +2  \d{4}-\d\d-\d\d \d\d:\d\d  running +2 +0  \(no title\)$/m)
  assert.match(listed.stdout, /^ +1  \d{4}-\d\d-\d\d \d\d:\d\d  queued +2 +0  \(no title\)$/m)
})

test('--show of an interrupted investigation prints its report, saying why it has no pages', async () => {
  const env = databaseEnv('show-interrupted')
  const db = await openDatabase(env.CLAIMTRACE_DB)
  await addInvestigation(db, createInvestigation({ startUrl: 'https://a.example/start', maxDepth: 2, maxPages: 25, timeLimitMs: 90_000 }))
  await markUnfinishedInterrupted(db)
  await closeDatabase(db)

  const { code, stdout } = await runCli(['--show', '1'], env)
  assert.equal(code, 0)
  assert.match(stdout, /Crawl: https:\/\/a\.example\/start/)
  assert.match(stdout, /Status: +failed, 0 pages \(0 fetched,/)
  assert.match(stdout, /Stopped: +the server stopped before this crawl finished, so none of its pages were saved/)
})

test('a database that can\'t be opened stops a --save crawl before anything is fetched', async () => {
  const env = databaseEnv('other-version')
  const other = new DatabaseSync(env.CLAIMTRACE_DB)
  other.exec('PRAGMA user_version = 2') // as if made by a later ClaimTrace
  other.close()

  const site = await startCrawlSite()
  const { code, stdout, stderr } = await runCli(['--depth', '1', '--save', site.url('/crawl/start')], env)
  await site.close()

  assert.equal(code, 1)
  assert.match(stderr, /Could not open the database \(.*other-version\.db\): This database uses schema version 2/)
  assert.equal(stdout, '')
  assert.deepEqual(site.requests, [])

  const list = await runCli(['--list'], env)
  assert.equal(list.code, 1)
  assert.match(list.stderr, /Could not open the database/)
})

test('if saving fails, the report is still printed, then the command exits 1', async () => {
  const env = databaseEnv('read-only')
  await runCli(['--list'], env) // creates the database
  fs.chmodSync(env.CLAIMTRACE_DB, 0o444) // then nothing can be written to it

  const site = await startCrawlSite()
  const { code, stdout, stderr } = await runCli(['--depth', '1', '--save', site.url('/crawl/start')], env)
  await site.close()
  fs.chmodSync(env.CLAIMTRACE_DB, 0o644)

  assert.equal(code, 1)
  assert.match(stdout, /Status: +done, 4 pages/)
  assert.match(stderr, /Could not save the crawl to the database: attempt to write a readonly database/)
})

test('options that don\'t go together exit 1 with a message', async () => {
  const cases = [
    [['--list', 'https://a.example/'], /--list doesn't take urls \(got https:\/\/a\.example\/\)/],
    [['--list', '--show', '1'], /--list and --show can't be used together/],
    [['--list', '--json', 'list.json'], /--json can't be used with --list/],
    [['--list', '--cache'], /--cache can't be used with --list/],
    [['--show', '1', '--depth', '1'], /--depth can't be used with --show/],
    [['--show', '1', '--save'], /--save can't be used with --show/],
    [['--show', '1', '--file', 'urls.txt'], /--file can't be used with --show/],
    [['--save', 'https://a.example/'], /--save only applies to crawls, add --depth <n>/]
  ]
  for (const [args, message] of cases) {
    const { code, stderr } = await runCli(args, databaseEnv('conflicts'))
    assert.equal(code, 1, args.join(' '))
    assert.match(stderr, message, args.join(' '))
  }
})

test('a crawl without --save doesn\'t create the database', async () => {
  const dbPath = path.join(tempDir, 'never-created', 'claimtrace.db')
  const site = await startCrawlSite()
  const { code } = await runCli(['--depth', '1', site.url('/crawl/start')], { CLAIMTRACE_DB: dbPath })
  await site.close()

  assert.equal(code, 0)
  assert.ok(!fs.existsSync(path.dirname(dbPath)))
})
