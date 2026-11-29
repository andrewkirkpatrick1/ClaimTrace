import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer, articleHtml } from './helpers.js'
import { openDatabase, closeDatabase } from '../src/db/database.js'
import { addInvestigation, loadCrawl } from '../src/db/investigationStore.js'
import { createInvestigation, INVESTIGATION_STATUS } from '../src/models/investigation.js'

// These run the real server (src/serve.js) in a child process, as `npm run serve`
// would, and talk to it over HTTP. That's the only way to test what only the whole
// program does: reading its settings, the startup sweep, and stopping on a signal.

const SERVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'serve.js')

// A small site for the server to crawl. /slow holds its answer until the test
// calls letSlowAnswer(), so a crawl can be caught running.
let site
let tempDir
let slowAnswers = []
const letSlowAnswer = () => slowAnswers.splice(0).forEach(answer => answer())

before(async () => {
  site = await startServer({
    '/start': { body: articleHtml('Start', ['/one', '/two']) },
    '/one': { body: articleHtml('One') },
    '/two': { body: articleHtml('Two') },
    '/slow': (req, res) => slowAnswers.push(() => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(articleHtml('Slow'))
    })
  })
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimtrace-serve-test-'))
})

after(async () => {
  letSlowAnswer()
  await site.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

let dbCount = 0
const newDbPath = () => path.join(tempDir, `serve-${++dbCount}.db`)

/*************************************************************
startServe(t, env)
Runs `node src/serve.js` with PORT=0 (any free port), a database of
its own in the temp folder, and no wait between requests to one host
(every page comes from one local site). env adds or replaces variables.
The child is killed when the test ends, even if it fails part way.

OUT: { output(), waitFor(pattern), exited, url(path), dbPath, child }
  output()          everything printed so far: { stdout, stderr }
  waitFor(pattern)  resolves with the match once stdout matches;
                    rejects if the server exits first
  exited            resolves with { code, signal } when it exits
  url('/x')         the server's address, once it's listening
*************************************************************/
function startServe (t, env = {}) {
  const dbPath = env.CLAIMTRACE_DB ?? newDbPath()
  const childEnv = { ...process.env, PORT: '0', CLAIMTRACE_DB: dbPath, CLAIMTRACE_MIN_DELAY_MS: '0', ...env }
  if (!('HOST' in env)) delete childEnv.HOST // so the default is what's tested

  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVE], { env: childEnv })
  const out = { stdout: '', stderr: '' }
  let done = false
  const waiting = [] // { pattern, resolve, reject }

  const check = () => {
    for (const waiter of [...waiting]) {
      const match = out.stdout.match(waiter.pattern)
      if (match) {
        waiting.splice(waiting.indexOf(waiter), 1)
        waiter.resolve(match)
      } else if (done) {
        waiter.reject(new Error(`The server exited before printing ${waiter.pattern}:\n${out.stdout}${out.stderr}`))
      }
    }
  }
  child.stdout.on('data', chunk => { out.stdout += chunk; check() })
  child.stderr.on('data', chunk => { out.stderr += chunk })
  const exited = new Promise(resolve => child.on('close', (code, signal) => {
    done = true
    check()
    resolve({ code, signal })
  }))

  t.after(async () => {
    if (!done) {
      child.kill('SIGKILL')
      await exited
    }
  })

  let address = null
  return {
    child,
    dbPath,
    exited,
    output: () => ({ ...out }),
    waitFor: pattern => new Promise((resolve, reject) => {
      waiting.push({ pattern, resolve, reject })
      check()
    }),
    async listening () {
      const [, url] = await this.waitFor(/listening on (http:\/\/\S+)/)
      address = url
      return url
    },
    url: urlPath => address + urlPath
  }
}

// A JSON request to the server: resolves with { status, body }
async function api (url, { method = 'GET', body } = {}) {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  return { status: response.status, body: await response.json() }
}

// Asks for an investigation until its status is one of statuses
async function waitForStatus (serve, id, statuses) {
  for (let tries = 0; tries < 200; tries++) {
    const { body } = await api(serve.url(`/api/investigations/${id}`))
    if (statuses.includes(body.investigation.status)) return body
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Investigation ${id} never got to ${statuses.join(' or ')}`)
}

async function savedInvestigation (dbPath, id) {
  const db = await openDatabase(dbPath)
  try {
    return (await loadCrawl(db, id)).investigation
  } finally {
    await closeDatabase(db)
  }
}

test('starts on 127.0.0.1 with the port it was given, answers requests, and logs each one', async t => {
  const serve = startServe(t)
  const url = await serve.listening()
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/, 'HOST defaults to this computer only')
  assert.ok(serve.output().stdout.includes(`(database ${serve.dbPath})`))

  const answer = await api(serve.url('/api/investigations'))
  assert.deepEqual(answer, { status: 200, body: { investigations: [] } })
  await serve.waitFor(/Z {2}GET \/api\/investigations 200 \d+ ms\n/)

  serve.child.kill('SIGINT')
  assert.deepEqual(await serve.exited, { code: 0, signal: null })
  assert.match(serve.output().stdout, /stopping \(SIGINT\): no new requests or crawls\n.*Z {2}stopped\n$/)
  assert.equal(serve.output().stderr, '')
})

test('runs a real crawl in the background: POST, then GET until it\'s done', async t => {
  const serve = startServe(t)
  await serve.listening()

  const posted = await api(serve.url('/api/investigations'), { method: 'POST', body: { url: site.url('/start'), depth: 1 } })
  assert.equal(posted.status, 202)
  assert.equal(posted.body.id, 1)

  const done = await waitForStatus(serve, 1, ['done', 'failed'])
  assert.equal(done.investigation.status, 'done')
  assert.equal(done.progress, null)
  assert.deepEqual(done.pages.map(page => page.title), ['Start', 'One', 'Two'])
  assert.equal(done.links.length, 2)
  assert.equal(done.investigation.waitedMs, 0, 'CLAIMTRACE_MIN_DELAY_MS=0 reached the crawl: no 1 s waits between pages')

  await serve.waitFor(/crawl 1 started: http:\/\/127\.0\.0\.1:\d+\/start\n/)
  await serve.waitFor(/crawl 1 finished: done, 3 pages\n/)

  // The GETs asking how it was going aren't logged (shouldLog), but a 404 is.
  // Its line also shows the earlier GETs' lines would be there by now.
  await api(serve.url('/api/investigations/99'))
  await serve.waitFor(/Z {2}GET \/api\/investigations\/99 404 \d+ ms\n/)
  assert.doesNotMatch(serve.output().stdout, /GET \/api\/investigations\/1 /)

  serve.child.kill('SIGTERM')
  assert.equal((await serve.exited).code, 0)
})

test('at startup, investigations a stopped server left unfinished are marked interrupted', async t => {
  const dbPath = newDbPath()
  const db = await openDatabase(dbPath)
  for (const status of [INVESTIGATION_STATUS.RUNNING, INVESTIGATION_STATUS.QUEUED]) {
    await addInvestigation(db, createInvestigation({ startUrl: 'https://a.example/', maxDepth: 2, maxPages: 25, timeLimitMs: 90_000, status }))
  }
  await closeDatabase(db)

  const serve = startServe(t, { CLAIMTRACE_DB: dbPath })
  await serve.listening()
  assert.match(serve.output().stdout, /marked 2 unfinished investigations as interrupted: the server stopped last time before they finished\n.*listening on/)

  const { body } = await api(serve.url('/api/investigations/1'))
  assert.equal(body.investigation.status, 'failed')
  assert.equal(body.investigation.stopReason, 'interrupted')
})

test('SIGTERM mid-crawl exits straight away, marking the running and waiting crawls interrupted', async t => {
  const serve = startServe(t)
  await serve.listening()

  const slow = { url: site.url('/slow'), depth: 1 }
  await api(serve.url('/api/investigations'), { method: 'POST', body: slow }) // 1: held by /slow
  await api(serve.url('/api/investigations'), { method: 'POST', body: slow }) // 2: waits in line
  await waitForStatus(serve, 1, ['running'])
  while (slowAnswers.length === 0) await new Promise(resolve => setTimeout(resolve, 10))

  const startedAt = Date.now()
  serve.child.kill('SIGTERM')
  assert.deepEqual(await serve.exited, { code: 0, signal: null })
  assert.ok(Date.now() - startedAt < 2000, 'it didn\'t wait for the crawl')
  letSlowAnswer()

  assert.match(serve.output().stdout, /stopping \(SIGTERM\)[^\n]*\n.*stopped: marked 2 unfinished investigations as interrupted\n$/)
  assert.equal(serve.output().stderr, '', 'the crawl left running logs nothing after the database is closed')
  for (const id of [1, 2]) {
    const investigation = await savedInvestigation(serve.dbPath, id)
    assert.deepEqual([investigation.status, investigation.stopReason], ['failed', 'interrupted'], `investigation ${id}`)
  }
})

test('a bad setting stops the server before it starts, with a sentence saying which', async t => {
  const serve = startServe(t, { PORT: 'abc' })
  assert.equal((await serve.exited).code, 1)
  assert.deepEqual(serve.output(), { stdout: '', stderr: 'PORT must be a whole number from 0 to 65535, got "abc"\n' })
})

test('a database it can\'t open stops the server before it starts', async t => {
  const notADatabase = path.join(tempDir, 'not-a-database.db')
  fs.writeFileSync(notADatabase, 'this is just text')
  const serve = startServe(t, { CLAIMTRACE_DB: notADatabase })
  assert.equal((await serve.exited).code, 1)
  assert.match(serve.output().stderr, /^Couldn't open the database .*not-a-database\.db: /)
})

test('a port already in use stops the second server, and it leaves the first one\'s crawls alone', async t => {
  const first = startServe(t)
  const port = new URL(await first.listening()).port
  await api(first.url('/api/investigations'), { method: 'POST', body: { url: site.url('/slow'), depth: 1 } })
  await waitForStatus(first, 1, ['running'])

  const second = startServe(t, { PORT: port, CLAIMTRACE_DB: first.dbPath })
  assert.equal((await second.exited).code, 1)
  assert.equal(second.output().stderr, `Port ${port} is already in use on 127.0.0.1. Is ClaimTrace already running? Stop it, or set PORT to another number.\n`)

  const { body } = await api(first.url('/api/investigations/1'))
  assert.equal(body.investigation.status, 'running', 'the second server didn\'t mark it interrupted')

  letSlowAnswer()
  await waitForStatus(first, 1, ['done'])
})

test('HOST sets the address it listens on, and one this computer doesn\'t have is refused', async t => {
  const local = startServe(t, { HOST: 'localhost' })
  assert.match(await local.listening(), /^http:\/\/(127\.0\.0\.1|\[::1\]):\d+$/)

  const elsewhere = startServe(t, { HOST: '192.0.2.1' }) // a documentation-only address, never anyone's
  assert.equal((await elsewhere.exited).code, 1)
  assert.equal(elsewhere.output().stderr, 'Can\'t listen on HOST 192.0.2.1: it isn\'t an address of this computer.\n')
})

// Opens a raw connection to the server and sends the start of a POST whose body is
// `body` long, but only its first character. Resolves with { socket, response },
// where response resolves with everything the server sent back once it hangs up.
async function startPost (serve, body) {
  const { port } = new URL(serve.url('/'))
  const socket = net.connect(port, '127.0.0.1')
  await new Promise(resolve => socket.once('connect', resolve))
  let received = ''
  socket.on('data', chunk => { received += chunk })
  const response = new Promise(resolve => socket.on('close', () => resolve(received)))
  socket.write(`POST /api/investigations HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body[0]}`)
  return { socket, response }
}

test('a request in progress when the server stops still gets its answer, but no new crawl', async t => {
  const serve = startServe(t)
  await serve.listening()
  const body = JSON.stringify({ url: site.url('/start'), depth: 1 })
  const { socket, response } = await startPost(serve, body)
  await new Promise(resolve => setTimeout(resolve, 50)) // the server has the request's start

  serve.child.kill('SIGTERM')
  await serve.waitFor(/stopping \(SIGTERM\)/)
  socket.write(body.slice(1))

  const answer = await response
  assert.match(answer, /^HTTP\/1\.1 503 Service Unavailable\r\n/)
  assert.match(answer, /"error": "The server is shutting down\. Try again in a minute\."/)
  assert.equal((await serve.exited).code, 0)
  assert.match(serve.output().stdout, /POST \/api\/investigations 503 \d+ ms\n.*Z {2}stopped\n$/)
})

test('a request that never finishes is cut off 3 s after the server is told to stop', async t => {
  const serve = startServe(t)
  await serve.listening()
  const { response } = await startPost(serve, '{"url": "https://example.com/", "depth": 1}')
  await new Promise(resolve => setTimeout(resolve, 50))

  const startedAt = Date.now()
  serve.child.kill('SIGTERM')
  assert.equal((await serve.exited).code, 0)
  const took = Date.now() - startedAt
  assert.ok(took >= 2900 && took < 5000, `stopped after ${took} ms`)
  assert.equal(await response, '', 'the connection was closed with nothing sent')
})
