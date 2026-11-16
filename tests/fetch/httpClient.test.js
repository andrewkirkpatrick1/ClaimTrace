import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { fetchHtml, fetchText, createFetchResult, describeFetchError, FETCH_LIMITS } from '../../src/fetch/httpClient.js'
import { USER_AGENT } from '../../src/fetch/userAgent.js'
import { FETCH_STATUS } from '../../src/models/page.js'
import { startServer, unreachableUrl } from '../helpers.js'

let server

before(async () => {
  server = await startServer({
    '/article': { body: '<html><body><p>Hello</p></body></html>' },
    '/old-address': { status: 301, headers: { Location: '/article' } },
    '/blocked': { status: 403, body: 'Forbidden' },
    '/broken': { status: 500, body: 'Server error' },
    '/paper.pdf': { headers: { 'Content-Type': 'application/pdf' }, body: '%PDF-1.4 not really a pdf' },
    '/robots.txt': { headers: { 'Content-Type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' },
    '/xhtml': { headers: { 'Content-Type': 'Application/XHTML+XML; charset=utf-8' }, body: '<html><body><p>Hi</p></body></html>' },
    '/big': { body: 'x'.repeat(2000) }, // no Content-Length (sent in chunks), so the size is only known while reading
    // never answers at all
    '/hangs': () => {},
    // sends the headers and part of the page, then stalls
    '/stalls': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.write('<html><body><p>The start of a page')
    },
    // says it's huge, sends a little, then stalls: only checking the header can catch it quickly
    '/says-huge': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': String(50 * 1024 * 1024) })
      res.write('<html>')
    },
    // no Content-Type header at all
    '/no-type': (req, res) => {
      res.writeHead(200)
      res.end('<html><body><p>No type</p></body></html>')
    }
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

  assert.equal(result.error, 'Fetch failed: connection refused (ECONNREFUSED)')
  assert.equal(result.failure, null) // a plain failure
  assert.equal(result.statusCode, null)
  assert.equal(result.html, null)
})

test('an invalid url returns an error instead of throwing', async () => {
  const result = await fetchHtml('not a url')
  assert.equal(result.error, 'Fetch failed: invalid url (ERR_INVALID_URL)')
})

test('a site that never answers times out', async () => {
  const result = await fetchHtml(server.url('/hangs'), { timeoutMs: 50 })

  assert.equal(result.failure, FETCH_STATUS.TIMED_OUT)
  assert.equal(result.error, 'Timed out after 0.05 s')
  assert.equal(result.statusCode, null) // no response arrived
  assert.equal(result.html, null)
})

test('a page that stalls halfway through times out too', async () => {
  const result = await fetchHtml(server.url('/stalls'), { timeoutMs: 100 })

  assert.equal(result.failure, FETCH_STATUS.TIMED_OUT)
  assert.equal(result.statusCode, 200) // the response started, the page never finished
  assert.equal(result.html, null)
})

test('the timeout is 10 seconds unless told otherwise', () => {
  assert.equal(FETCH_LIMITS.timeoutMs, 10_000)
})

test('a pdf is rejected as not html, without its content', async () => {
  const result = await fetchHtml(server.url('/paper.pdf'))

  assert.equal(result.failure, FETCH_STATUS.NOT_HTML)
  assert.equal(result.error, 'Not a web page: application/pdf')
  assert.equal(result.statusCode, 200)
  assert.equal(result.contentType, 'application/pdf')
  assert.equal(result.html, null)
})

test('xhtml is accepted, whatever the case of its content type', async () => {
  const result = await fetchHtml(server.url('/xhtml'))
  assert.equal(result.error, null)
  assert.equal(result.html, '<html><body><p>Hi</p></body></html>')
})

test('a page with no content type is still read', async () => {
  const result = await fetchHtml(server.url('/no-type'))
  assert.equal(result.error, null)
  assert.equal(result.contentType, null)
  assert.equal(result.html, '<html><body><p>No type</p></body></html>')
})

test('a page bigger than the size cap is rejected', async () => {
  const result = await fetchHtml(server.url('/big'), { maxBytes: 1000 })

  assert.equal(result.failure, null) // too big is a plain failure
  assert.equal(result.error, 'Page too large: over 1,000 bytes')
  assert.equal(result.html, null)

  const fits = await fetchHtml(server.url('/big'), { maxBytes: 2000 })
  assert.equal(fits.html.length, 2000) // exactly the cap is fine
})

test('a page whose Content-Length is over the cap is rejected before reading it', async () => {
  // If the header weren't checked, this would stall until the timeout instead
  const result = await fetchHtml(server.url('/says-huge'), { timeoutMs: 1000 })

  assert.equal(result.error, 'Page too large: over 20,971,520 bytes')
  assert.equal(result.html, null)
})

test('the size cap is well above a 6.3 MB live blog', () => {
  assert.ok(FETCH_LIMITS.maxBytes >= 3 * 6.3 * 1024 * 1024)
})

test('describeFetchError explains common network errors', () => {
  const networkError = code => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('low-level message'), { code }) })

  assert.equal(describeFetchError(networkError('ENOTFOUND')), 'Fetch failed: site not found (ENOTFOUND)')
  assert.equal(describeFetchError(networkError('ECONNRESET')), 'Fetch failed: connection reset by the site (ECONNRESET)')
  assert.equal(describeFetchError(networkError('CERT_HAS_EXPIRED')), 'Fetch failed: security certificate expired (CERT_HAS_EXPIRED)')
  // any ERR_SSL_ code: openssl's own message is unreadable ("802151F2...:error:0A00010B:SSL routines:...")
  assert.equal(describeFetchError(networkError('ERR_SSL_WRONG_VERSION_NUMBER')), 'Fetch failed: secure connection (https) failed (ERR_SSL_WRONG_VERSION_NUMBER)')
  // a code with no friendly message keeps the low-level message and the code
  assert.equal(describeFetchError(networkError('EWHATEVER')), 'Fetch failed: low-level message (EWHATEVER)')
  // a cause with no code (e.g. too many redirects) keeps its message
  const noCode = Object.assign(new TypeError('fetch failed'), { cause: new Error('redirect count exceeded') })
  assert.equal(describeFetchError(noCode), 'Fetch failed: redirect count exceeded')
  // no cause at all
  assert.equal(describeFetchError(new Error('boom')), 'Fetch failed: boom')
})

test('createFetchResult starts with everything empty', () => {
  assert.deepEqual(createFetchResult('https://example.com/a'), {
    requestedUrl: 'https://example.com/a',
    finalUrl: null,
    statusCode: null,
    contentType: null,
    html: null,
    fromCache: false,
    error: null,
    failure: null
  })
})

/*************************************************************
fetchText: the shared download that fetchHtml and robots.txt use
*************************************************************/

test('fetchText reads any content type by default, into text', async () => {
  const result = await fetchText(server.url('/robots.txt'))

  assert.equal(result.error, null)
  assert.equal(result.text, 'User-agent: *\nDisallow: /private')
  assert.equal(result.contentType, 'text/plain')
  assert.equal(result.statusCode, 200)
  assert.equal('html' in result, false)
})

test('fetchText sends the Accept header it is given, and ClaimTraceBot\'s User-Agent', async () => {
  await fetchText(server.url('/robots.txt'), { accept: 'text/plain' })
  const { headers } = server.requests.at(-1)

  assert.equal(headers.accept, 'text/plain')
  assert.equal(headers['user-agent'], USER_AGENT)
})

test('fetchText turns away content types not in the list', async () => {
  const result = await fetchText(server.url('/robots.txt'), { contentTypes: ['text/html'] })
  assert.equal(result.failure, FETCH_STATUS.NOT_HTML)
  assert.equal(result.text, null)
})

test('fetchText keeps the status code and the size cap', async () => {
  const missing = await fetchText(server.url('/nothing-here'))
  assert.equal(missing.statusCode, 404)
  assert.equal(missing.error, 'Response failed: 404 Not Found')

  const big = await fetchText(server.url('/big'), { maxBytes: 1000 })
  assert.equal(big.error, 'Page too large: over 1,000 bytes')
  assert.equal(big.text, null)
})
