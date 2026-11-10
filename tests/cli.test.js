import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer, readFixture } from './helpers.js'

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
// The cache always points at a temporary folder so tests never touch .cache/
function runCli (args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, CLAIMTRACE_CACHE_DIR: path.join(tempDir, 'cache') }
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
