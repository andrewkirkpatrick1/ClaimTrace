import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { fetchHtml, createFetchResult } from '../../src/fetch/httpClient.js'
import { USER_AGENT } from '../../src/fetch/userAgent.js'
import { startServer, unreachableUrl } from '../helpers.js'

let server

before(async () => {
  server = await startServer({
    '/article': { body: '<html><body><p>Hello</p></body></html>' },
    '/old-address': { status: 301, headers: { Location: '/article' } },
    '/blocked': { status: 403, body: 'Forbidden' },
    '/broken': { status: 500, body: 'Server error' }
  })
})

after(() => server.close())

test('downloads a page', async () => {
  const result = await fetchHtml(server.url('/article'))

  assert.equal(result.error, null)
  assert.equal(result.html, '<html><body><p>Hello</p></body></html>')
  assert.equal(result.statusCode, 200)
  assert.equal(result.contentType, 'text/html; charset=utf-8')
  assert.equal(result.requestedUrl, server.url('/article'))
  assert.equal(result.finalUrl, server.url('/article'))
  assert.equal(result.fromCache, false)
})

test('follows redirects and records the final url', async () => {
  const result = await fetchHtml(server.url('/old-address'))

  assert.equal(result.error, null)
  assert.equal(result.requestedUrl, server.url('/old-address'))
  assert.equal(result.finalUrl, server.url('/article'))
})

test('identifies itself as ClaimTraceBot and asks for html', async () => {
  await fetchHtml(server.url('/article'))
  const { headers } = server.requests.at(-1)

  assert.equal(headers['user-agent'], USER_AGENT)
  assert.match(headers.accept, /^text\/html/)
})

test('error responses keep the status code and have no html', async () => {
  const blocked = await fetchHtml(server.url('/blocked'))
  assert.equal(blocked.statusCode, 403)
  assert.equal(blocked.html, null)
  assert.equal(blocked.error, 'Response failed: 403 Forbidden')

  const missing = await fetchHtml(server.url('/missing'))
  assert.equal(missing.statusCode, 404)
  assert.equal(missing.error, 'Response failed: 404 Not Found')

  const broken = await fetchHtml(server.url('/broken'))
  assert.equal(broken.statusCode, 500)
})

test('a site that can\'t be reached returns an error and no status code', async () => {
  const result = await fetchHtml(await unreachableUrl())

  assert.match(result.error, /^Fetch failed:/)
  assert.equal(result.statusCode, null)
  assert.equal(result.html, null)
})

test('an invalid url returns an error instead of throwing', async () => {
  const result = await fetchHtml('not a url')
  assert.match(result.error, /^Fetch failed:/)
})

test('createFetchResult starts with everything empty', () => {
  assert.deepEqual(createFetchResult('https://example.com/a'), {
    requestedUrl: 'https://example.com/a',
    finalUrl: null,
    statusCode: null,
    contentType: null,
    html: null,
    fromCache: false,
    error: null
  })
})
