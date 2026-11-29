import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { createApiServer, RETRY_AFTER_SECONDS } from '../../src/server/api.js'
import { HTTP_LIMITS } from '../../src/server/httpJson.js'
import { createCrawlRunner } from '../../src/server/crawlRunner.js'
import { crawl } from '../../src/crawl/crawler.js'
import { openDatabase, closeDatabase, IN_MEMORY } from '../../src/db/database.js'
import { listInvestigations } from '../../src/db/investigationStore.js'
import { articleHtml, allowAllRobots, noWaiting, fakeGetHtml, gatedGetHtml, letEverythingThrough } from '../helpers.js'

// The same tiny fake web as the crawl runner's tests
const A_START = 'https://a.example/start'
const C_START = 'https://c.example/start'
const fakeWeb = fakeGetHtml({
  [A_START]: articleHtml('A start', ['https://a.example/one', 'https://b.example/two']),
  'https://a.example/one': articleHtml('One'),
  'https://b.example/two': articleHtml('Two'),
  [C_START]: articleHtml('C start')
})

/*************************************************************
startApi(t, { gate, maxWaiting, runner, onEvent })
Starts the real API server on a free port, with an in-memory
database and a crawl runner on the fake web (or the runner given).
With gate (from gatedGetHtml), the runner's requests go through it.

Everything is closed when the test t ends, passed or failed (t.after),
first letting any held requests through: a test that fails part way
must not leave a server open, or node would wait for it forever.

Returns { url(path), db, runner, events, closeDatabase() }.
closeDatabase() closes the database early, for a test about a
database that has gone away.
*************************************************************/
async function startApi (t, { gate, maxWaiting, runner: givenRunner, onEvent } = {}) {
  const db = await openDatabase(IN_MEMORY)
  const events = []
  const getHtml = gate ? gate.getHtml : fakeWeb
  const runner = givenRunner ?? createCrawlRunner({ db, maxWaiting, crawlOptions: { getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })
  const server = createApiServer({ db, runner, onEvent: onEvent ?? (event => events.push(event)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  let databaseOpen = true
  t.after(async () => {
    if (gate) await letEverythingThrough(gate, runner)
    else await runner.idle?.()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    if (databaseOpen) await closeDatabase(db)
  })

  return {
    url: path => `http://127.0.0.1:${port}${path}`,
    db,
    runner,
    events,
    closeDatabase: async () => {
      databaseOpen = false
      await closeDatabase(db)
    }
  }
}

// POSTs body (an object, sent as JSON, or a string sent as it is)
function post (api, path, body, { contentType = 'application/json' } = {}) {
  return fetch(api.url(path), {
    method: 'POST',
    headers: contentType === null ? {} : { 'Content-Type': contentType },
    body: typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body)
  })
}

async function getJson (api, path) {
  const response = await fetch(api.url(path))
  return { status: response.status, body: await response.json() }
}

// The response's status and JSON body, for comparing in one go
async function answer (response) {
  return { status: response.status, body: await response.json() }
}

// Sends a POST whose body goes out in pieces without a Content-Length
// (Transfer-Encoding: chunked), the way a streaming client would
function postInChunks (api, path, chunks) {
  return new Promise((resolve, reject) => {
    const request = http.request(api.url(path), { method: 'POST', headers: { 'Content-Type': 'application/json' } }, response => {
      let text = ''
      response.on('data', chunk => { text += chunk })
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: JSON.parse(text) }))
    })
    request.on('error', reject)
    for (const chunk of chunks) request.write(chunk)
    request.end()
  })
}

const GOOD_REQUEST = { url: A_START, depth: 1 }

test('POST starts an investigation and answers at once: 202, where to find it, and its place in line', async t => {
  const api = await startApi(t)
  const response = await post(api, '/api/investigations', GOOD_REQUEST)

  assert.equal(response.status, 202)
  assert.equal(response.headers.get('location'), '/api/investigations/1')
  assert.deepEqual(await response.json(), { id: 1, status: 'running', queuePosition: null })
})

test('GET of a finished investigation gives the whole crawl, just as crawl() returns it, with no progress', async t => {
  const api = await startApi(t)
  await post(api, '/api/investigations', GOOD_REQUEST)
  await api.runner.idle()

  const { status, body } = await getJson(api, '/api/investigations/1')
  assert.equal(status, 200)
  assert.deepEqual(Object.keys(body), ['investigation', 'progress', 'pages', 'links'])
  assert.equal(body.progress, null)
  assert.equal(body.investigation.id, 1)
  assert.equal(body.investigation.status, 'done')

  const direct = await crawl(A_START, { maxDepth: 1, getHtml: fakeWeb, robots: allowAllRobots, rateLimiter: noWaiting })
  assert.deepEqual(body.pages, direct.pages)
  assert.deepEqual(body.links, direct.links)
})

test('GET while crawls are running or waiting gives their progress, and no pages yet', async t => {
  const gate = gatedGetHtml(fakeWeb)
  const api = await startApi(t, { gate })
  await post(api, '/api/investigations', GOOD_REQUEST)
  const second = await post(api, '/api/investigations', { url: C_START, depth: 2 })
  assert.deepEqual(await second.json(), { id: 2, status: 'queued', queuePosition: 1 })

  await gate.requested() // A's start page
  gate.release()
  await gate.requested() // the next page: one fetched

  const running = await getJson(api, '/api/investigations/1')
  assert.equal(running.status, 200)
  assert.equal(running.body.investigation.status, 'running')
  assert.equal(running.body.investigation.finishedAt, null)
  // elapsedMs is by the server's real clock here, so only its type is known
  const { elapsedMs, ...counts } = running.body.progress
  assert.deepEqual(counts, { queuePosition: null, pagesFetched: 1, pagesWaiting: 2, maxPages: 25 })
  assert.ok(Number.isInteger(elapsedMs) && elapsedMs >= 0, `elapsedMs ${elapsedMs}`)
  assert.deepEqual([running.body.pages, running.body.links], [[], []])

  const waiting = await getJson(api, '/api/investigations/2')
  assert.equal(waiting.body.investigation.status, 'queued')
  assert.deepEqual(waiting.body.progress, { queuePosition: 1, pagesFetched: 0, pagesWaiting: 0, maxPages: 25, elapsedMs: null })

  await letEverythingThrough(gate, api.runner)
  const done = await getJson(api, '/api/investigations/2')
  assert.equal(done.body.investigation.status, 'done')
  assert.equal(done.body.progress, null)
  assert.equal(done.body.pages.length, 1)
})

test('a failed investigation is still a 200: the request worked, the failure is what was found', async t => {
  const api = await startApi(t)
  await post(api, '/api/investigations', { url: 'https://nowhere.example/missing', depth: 1 })
  await api.runner.idle()

  const { status, body } = await getJson(api, '/api/investigations/1')
  assert.equal(status, 200)
  assert.equal(body.investigation.status, 'failed')
  assert.equal(body.pages[0].fetchStatus, 'failed')
})

test('GET /api/investigations lists every investigation, newest first, inside an object', async t => {
  const api = await startApi(t)
  assert.deepEqual(await getJson(api, '/api/investigations'), { status: 200, body: { investigations: [] } })

  await post(api, '/api/investigations', GOOD_REQUEST)
  await post(api, '/api/investigations', { url: C_START, depth: 2 })
  await api.runner.idle()

  const { status, body } = await getJson(api, '/api/investigations')
  assert.equal(status, 200)
  assert.deepEqual(body.investigations.map(({ id, title, status: state, pageCount }) => ({ id, title, status: state, pageCount })), [
    { id: 2, title: 'C start', status: 'done', pageCount: 1 },
    { id: 1, title: 'A start', status: 'done', pageCount: 3 }
  ])
  // A query string doesn't change the route
  assert.deepEqual(await getJson(api, '/api/investigations?page=2'), { status, body })
})

test('every response is JSON that browsers mustn\'t cache or reinterpret', async t => {
  const api = await startApi(t)
  const responses = [
    await post(api, '/api/investigations', GOOD_REQUEST),
    await fetch(api.url('/api/investigations/1')),
    await fetch(api.url('/api/investigations')),
    await fetch(api.url('/api/investigations/99')), // an error
    await post(api, '/api/investigations', '{not json')
  ]
  for (const response of responses) {
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8', response.url)
    assert.equal(response.headers.get('cache-control'), 'no-store', response.url)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', response.url)
    // Content-Length matches the bytes, and the JSON is indented like --json files
    const text = await response.text()
    assert.equal(Number(response.headers.get('content-length')), Buffer.byteLength(text))
    assert.equal(text, JSON.stringify(JSON.parse(text), null, 2) + '\n')
  }
})

test('404 for an investigation that doesn\'t exist, an id that can\'t exist, and paths that aren\'t there', async t => {
  const api = await startApi(t)
  await post(api, '/api/investigations', GOOD_REQUEST)
  await api.runner.idle()

  for (const [path, error] of [
    ['/api/investigations/99', 'No investigation with id 99'],
    ['/api/investigations/abc', 'No investigation with id abc'],
    ['/api/investigations/01', 'No investigation with id 01'], // 1 exists, but only as /1
    ['/api/investigations/0', 'No investigation with id 0'],
    ['/api/nothing', 'There\'s nothing at /api/nothing'],
    ['/nothing.js', 'There\'s nothing at /nothing.js'], // / is the page (staticRoutes.test.js)
    ['/api/investigations/', 'There\'s nothing at /api/investigations/'],
    ['/api/investigations/1/pages', 'There\'s nothing at /api/investigations/1/pages'],
    ['//api/investigations', 'There\'s nothing at //api/investigations']
  ]) {
    assert.deepEqual(await getJson(api, path), { status: 404, body: { error } }, path)
  }
})

test('405 with an Allow header when the path exists but not with that method', async t => {
  const api = await startApi(t)
  for (const [method, path, allowed] of [
    ['DELETE', '/api/investigations/1', 'GET'],
    ['PUT', '/api/investigations/1', 'GET'],
    ['POST', '/api/investigations/1', 'GET'],
    ['PUT', '/api/investigations', 'GET, POST'],
    ['DELETE', '/api/investigations', 'GET, POST']
  ]) {
    const response = await fetch(api.url(path), { method })
    assert.equal(response.status, 405, `${method} ${path}`)
    assert.equal(response.headers.get('allow'), allowed, `${method} ${path}`)
    assert.deepEqual(await response.json(), { error: `${method} isn't allowed on ${path} (only ${allowed})` })
  }
  // HEAD isn't supported either; it gets the status and headers without a body
  const head = await fetch(api.url('/api/investigations'), { method: 'HEAD' })
  assert.equal(head.status, 405)
  assert.equal(head.headers.get('allow'), 'GET, POST')
})

test('400 for a body that isn\'t JSON, with a sentence saying why, and nothing is saved', async t => {
  const api = await startApi(t)
  for (const [body, error] of [
    ['{"url": "https://a.example/start", "depth": 1', /^The request body isn't valid JSON \(.+\)$/],
    ['', /^The request body is empty: it should be JSON$/],
    ['  \n ', /^The request body is empty: it should be JSON$/],
    [new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), /^The request body isn't UTF-8 text$/] // {, two bytes UTF-8 never uses, }
  ]) {
    const { status, body: answered } = await answer(await post(api, '/api/investigations', body))
    assert.equal(status, 400, String(body))
    assert.match(answered.error, error)
  }
  assert.deepEqual(await listInvestigations(api.db), [])
})

test('400 with the validation\'s own sentence for values that can\'t be used', async t => {
  const api = await startApi(t)
  for (const [body, error] of [
    [{ depth: 2 }, '"url" is missing: send the article\'s address, like {"url": "https://...", "depth": 2}'],
    [{ url: 'example.com/story', depth: 2 }, '"url" isn\'t a full web address: it should start with http:// or https://, like https://www.example.com/story'],
    [{ url: A_START, depth: '2' }, '"depth" must be the number 1 or 2 (got "2")'],
    [{ url: A_START, depth: 2, maxPages: 1000 }, '"maxPages" can\'t be set: only "url" and "depth" can'],
    [[GOOD_REQUEST], 'The request body must be a JSON object, like {"url": "https://...", "depth": 2}']
  ]) {
    assert.deepEqual(await answer(await post(api, '/api/investigations', body)), { status: 400, body: { error } }, JSON.stringify(body))
  }
  assert.deepEqual(await listInvestigations(api.db), [])
})

test('415 for a body that isn\'t sent as JSON; a charset or capitals in the type are fine', async t => {
  const api = await startApi(t)
  const body = JSON.stringify(GOOD_REQUEST)
  const error = 'Send the request body as JSON, with the header Content-Type: application/json'

  // fetch labels a string body text/plain when nothing else is given
  for (const contentType of [null, 'text/plain', 'application/x-www-form-urlencoded', 'application/jsonx', 'text/json']) {
    assert.deepEqual(await answer(await post(api, '/api/investigations', body, { contentType })), { status: 415, body: { error } }, String(contentType))
  }
  for (const contentType of ['application/json; charset=utf-8', 'Application/JSON', ' application/json ;charset=UTF-8']) {
    assert.equal((await post(api, '/api/investigations', body, { contentType })).status, 202, contentType)
  }
})

test('413 for a body over 10 KB, whether its size is given up front or not, and the connection is closed', async t => {
  const api = await startApi(t)
  const limit = HTTP_LIMITS.maxBodyBytes
  assert.equal(limit, 10240)
  const error = 'The request body is too big: the most is 10 KB'

  // A good request padded with spaces (still valid JSON) to exactly the limit is fine...
  const request = JSON.stringify(GOOD_REQUEST)
  const exactly = request + ' '.repeat(limit - request.length)
  assert.equal((await post(api, '/api/investigations', exactly)).status, 202)

  // ...one byte more isn't, from its Content-Length alone
  const tooBig = await post(api, '/api/investigations', exactly + ' ')
  assert.equal(tooBig.status, 413)
  assert.equal(tooBig.headers.get('connection'), 'close')
  assert.deepEqual(await tooBig.json(), { error })

  // Sent in chunks with no Content-Length: counted as it arrives
  const chunked = await postInChunks(api, '/api/investigations', [request, ...Array(11).fill(' '.repeat(1024))])
  assert.equal(chunked.status, 413)
  assert.equal(chunked.headers.connection, 'close')
  assert.deepEqual(chunked.body, { error })

  // A chunked body under the limit is read like any other
  const small = await postInChunks(api, '/api/investigations', ['{"url": "https://c.example/start",', ' "depth": 1}'])
  assert.equal(small.status, 202)

  assert.equal((await listInvestigations(api.db)).length, 2)
})

test('a body whose Content-Length is over 10 KB is refused before it\'s sent', async t => {
  const api = await startApi(t)
  const { port } = new URL(api.url('/'))

  // A raw connection that says 20 KB are coming, sends a few bytes and then waits.
  // Only checking Content-Length can answer this: there's nothing big to count yet.
  const reply = await new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), '127.0.0.1')
    let text = ''
    socket.setTimeout(3000, () => {
      socket.destroy()
      reject(new Error('no answer: the server was waiting for the rest of the body'))
    })
    socket.on('data', chunk => { text += chunk })
    socket.on('end', () => resolve(text))
    socket.on('error', reject)
    socket.write('POST /api/investigations HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 20480\r\n\r\n{"url"')
  })
  assert.match(reply, /^HTTP\/1\.1 413 /)
  assert.match(reply, /The request body is too big: the most is 10 KB/)
})

test('a visitor who goes away part way through sending a body is a 400, not a crash', async t => {
  const api = await startApi(t)
  const { port } = new URL(api.url('/'))

  // Says 100 bytes are coming, sends 10, and hangs up
  const socket = net.connect(Number(port), '127.0.0.1')
  await new Promise(resolve => socket.on('connect', resolve))
  socket.write('POST /api/investigations HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"url": "h')
  await new Promise(resolve => setTimeout(resolve, 50))
  socket.destroy()

  // There's no one left to answer, but the server finishes the request cleanly
  while (!api.events.some(event => event.type === 'request')) await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(api.events.map(({ type, method, status }) => ({ type, method, status })), [{ type: 'request', method: 'POST', status: 400 }])
  assert.deepEqual(await listInvestigations(api.db), [])
})

test('503 with Retry-After when too many investigations are waiting, and nothing is saved', async t => {
  const gate = gatedGetHtml(fakeWeb)
  const api = await startApi(t, { gate, maxWaiting: 1 })
  await post(api, '/api/investigations', GOOD_REQUEST) // running
  await post(api, '/api/investigations', GOOD_REQUEST) // waiting: the line is full

  const turnedAway = await post(api, '/api/investigations', GOOD_REQUEST)
  assert.equal(turnedAway.status, 503)
  assert.equal(turnedAway.headers.get('retry-after'), String(RETRY_AFTER_SECONDS))
  assert.equal(RETRY_AFTER_SECONDS, 60)
  assert.deepEqual(await turnedAway.json(), { error: 'Too many investigations are waiting (1). Try again in a minute.' })
  assert.equal((await listInvestigations(api.db)).length, 2)

})

test('500 for anything unexpected: the visitor sees no details, the error goes to onEvent', async t => {
  const brokenRunner = {
    submit: async () => { throw new Error('secret detail: the runner is broken at runner.js:42') },
    progressOf: () => null
  }
  const api = await startApi(t, { runner: brokenRunner })

  const response = await post(api, '/api/investigations', GOOD_REQUEST)
  assert.equal(response.status, 500)
  const text = await response.text()
  assert.deepEqual(JSON.parse(text), { error: 'Something went wrong on the server.' })
  assert.doesNotMatch(text, /secret|runner\.js|at /)

  const errors = api.events.filter(event => event.type === 'error')
  assert.equal(errors.length, 1)
  assert.match(errors[0].error.message, /secret detail/)

  // The database failing is the same: 500, details to onEvent only
  await api.closeDatabase()
  const listed = await fetch(api.url('/api/investigations'))
  assert.deepEqual(await answer(listed), { status: 500, body: { error: 'Something went wrong on the server.' } })
  assert.equal(api.events.filter(event => event.type === 'error').length, 2)
})

test('every request is reported to onEvent with its method, path, status and time', async t => {
  const api = await startApi(t)
  await post(api, '/api/investigations', GOOD_REQUEST)
  await fetch(api.url('/api/investigations/1?x=1'))
  await fetch(api.url('/nowhere'))
  await api.runner.idle()

  const requests = api.events.filter(event => event.type === 'request')
  assert.deepEqual(requests.map(({ method, path, status }) => ({ method, path, status })), [
    { method: 'POST', path: '/api/investigations', status: 202 },
    { method: 'GET', path: '/api/investigations/1', status: 200 }, // the query string isn't part of the path
    { method: 'GET', path: '/nowhere', status: 404 }
  ])
  assert.ok(requests.every(event => Number.isInteger(event.ms) && event.ms >= 0))
  // An expected error (404) isn't an 'error' event: only bugs are
  assert.equal(api.events.filter(event => event.type === 'error').length, 0)
})

test('a log callback that throws doesn\'t break the answers', async t => {
  const api = await startApi(t, { onEvent: () => { throw new Error('logging broke') } })
  assert.equal((await post(api, '/api/investigations', GOOD_REQUEST)).status, 202)
  assert.equal((await fetch(api.url('/nowhere'))).status, 404)
})
