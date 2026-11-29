import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startInvestigation, getInvestigation, REQUEST_TIMEOUT_MS } from '../../public/investigation/apiClient.js'
import { createApiServer } from '../../src/server/api.js'
import { createCrawlRunner } from '../../src/server/crawlRunner.js'
import { openDatabase, closeDatabase, IN_MEMORY } from '../../src/db/database.js'
import { articleHtml, allowAllRobots, noWaiting, fakeGetHtml } from '../helpers.js'

// The page's two API requests, first against a fake fetch (every kind of
// answer, and no answer at all), then against the real API server.

// A fetch that records what it was asked and answers with one Response (or
// rejects with an error, as fetch does when there's no answer)
function fakeFetch (answer) {
  const calls = []
  async function fetch (path, init) {
    calls.push({ path, init, self: this })
    if (answer instanceof Error) throw answer
    return answer
  }
  return { fetch, calls }
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('startInvestigation POSTs the url and depth as JSON, and gives back the server\'s answer', async () => {
  const { fetch, calls } = fakeFetch(json(202, { id: 7, status: 'queued', queuePosition: 1 }))
  const answer = await startInvestigation({ url: 'https://www.example.com/story', depth: 2 }, { fetch })

  assert.deepEqual(answer, { ok: true, status: 202, body: { id: 7, status: 'queued', queuePosition: 1 } })
  assert.equal(calls.length, 1)
  const [{ path, init, self }] = calls
  assert.equal(path, '/api/investigations')
  assert.equal(init.method, 'POST')
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json' })
  assert.equal(init.body, '{"url":"https://www.example.com/story","depth":2}')
  assert.ok(init.signal instanceof AbortSignal, 'every request can time out')
  // Called as fetch(...), not options.fetch(...): the browser's fetch refuses the second
  assert.equal(self, undefined)
})

test('getInvestigation GETs the investigation\'s address', async () => {
  const body = { investigation: { id: 7, status: 'running' }, progress: { pagesFetched: 3 }, pages: [], links: [] }
  const { fetch, calls } = fakeFetch(json(200, body))
  assert.deepEqual(await getInvestigation(7, { fetch }), { ok: true, status: 200, body })
  assert.equal(calls[0].path, '/api/investigations/7')
  assert.equal(calls[0].init.method, 'GET')
  assert.ok(calls[0].init.signal instanceof AbortSignal)
})

test('an error answer becomes its kind and the server\'s own sentence', async () => {
  const rows = [
    [400, 'refused'],
    [413, 'refused'],
    [415, 'refused'],
    [503, 'refused'], // too many waiting: the sentence says to try again in a minute
    [404, 'notFound'],
    [500, 'serverError'],
    [502, 'serverError']
  ]
  for (const [status, kind] of rows) {
    const { fetch } = fakeFetch(json(status, { error: `Sentence for ${status}.` }))
    assert.deepEqual(await getInvestigation(7, { fetch }), { ok: false, kind, status, message: `Sentence for ${status}.` }, String(status))
  }
})

test('an error answer without the server\'s sentence (a proxy\'s html page) gets one written here', async () => {
  const html = status => new Response('<html><body>Bad Gateway</body></html>', { status, headers: { 'Content-Type': 'text/html' } })
  const rows = [
    [502, 'serverError', 'The server had a problem (502). Try again in a moment.'],
    [404, 'notFound', 'There\'s no such investigation.'],
    [403, 'refused', 'The server turned the request down (403).']
  ]
  for (const [status, kind, message] of rows) {
    const { fetch } = fakeFetch(html(status))
    assert.deepEqual(await getInvestigation(7, { fetch }), { ok: false, kind, status, message }, String(status))
  }
  // JSON, but with no sentence in it
  const { fetch } = fakeFetch(json(500, { error: 42 }))
  assert.equal((await getInvestigation(7, { fetch })).message, 'The server had a problem (500). Try again in a moment.')
})

test('a success the page can\'t read counts as a server problem', async () => {
  const { fetch } = fakeFetch(new Response('not json', { status: 200 }))
  assert.deepEqual(await getInvestigation(7, { fetch }), {
    ok: false, kind: 'serverError', status: 200, message: 'The server\'s answer couldn\'t be read. Try again in a moment.'
  })
})

test('no answer at all is unreachable, and a timeout says so', async () => {
  assert.equal(REQUEST_TIMEOUT_MS, 10_000)
  const down = fakeFetch(new TypeError('fetch failed'))
  assert.deepEqual(await getInvestigation(7, { fetch: down.fetch }), {
    ok: false, kind: 'unreachable', status: null, message: 'Couldn\'t reach the ClaimTrace server. Check your connection and try again.'
  })

  // What fetch rejects with when AbortSignal.timeout runs out
  const slow = fakeFetch(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
  assert.deepEqual(await startInvestigation({ url: 'https://www.example.com/', depth: 1 }, { fetch: slow.fetch }), {
    ok: false, kind: 'unreachable', status: null, message: 'The server took too long to answer. Try again in a moment.'
  })
})

test('against the real API server: start, follow, and the server\'s own error sentences', async t => {
  const START = 'https://a.example/start'
  const getHtml = fakeGetHtml({ [START]: articleHtml('Start', ['https://a.example/one']), 'https://a.example/one': articleHtml('One') })
  const db = await openDatabase(IN_MEMORY)
  const runner = createCrawlRunner({ db, crawlOptions: { getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })
  const server = createApiServer({ db, runner })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await runner.idle()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await closeDatabase(db)
  })
  // The page's fetch asks its own server, so paths are enough there; here they need the address
  const base = `http://127.0.0.1:${server.address().port}`
  const fetch = (path, init) => globalThis.fetch(base + path, init)

  const started = await startInvestigation({ url: START, depth: 1 }, { fetch })
  assert.deepEqual(started, { ok: true, status: 202, body: { id: 1, status: 'running', queuePosition: null } })

  await runner.idle()
  const done = await getInvestigation(1, { fetch })
  assert.equal(done.ok, true)
  assert.equal(done.body.investigation.status, 'done')
  assert.deepEqual(done.body.pages.map(page => page.title), ['Start', 'One'])

  const badUrl = await startInvestigation({ url: 'ftp://a.example/', depth: 1 }, { fetch })
  assert.equal(badUrl.ok, false)
  assert.equal(badUrl.kind, 'refused')
  assert.equal(badUrl.status, 400)
  assert.equal(badUrl.message, '"url" must start with http:// or https:// (this one starts with "ftp:")')

  const badDepth = await startInvestigation({ url: START, depth: 3 }, { fetch })
  assert.deepEqual([badDepth.kind, badDepth.status, badDepth.message], ['refused', 400, '"depth" must be the number 1 or 2 (got 3)'])

  assert.deepEqual(await getInvestigation(99, { fetch }), { ok: false, kind: 'notFound', status: 404, message: 'No investigation with id 99' })
})
