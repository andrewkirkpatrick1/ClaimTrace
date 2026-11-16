import { USER_AGENT } from './userAgent.js'
import { FETCH_STATUS } from '../models/page.js'

// Ask for html first; sites that serve several formats send the right one
const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5'

// How long one page may take, and how big it may be. A saved CNN live
// blog is 6.3 MB, so the cap leaves plenty of room for real articles
// while stopping a huge file from filling memory.
export const FETCH_LIMITS = Object.freeze({
  timeoutMs: 10_000,
  maxBytes: 20 * 1024 * 1024 // 20 MB
})

// Content types that can be parsed as html. Anything else (pdf, image, json...) isn't read.
const HTML_TYPES = ['text/html', 'application/xhtml+xml']

// Friendlier wording for the network error codes seen most often.
// Codes not listed here keep Node's own message.
const NETWORK_ERRORS = {
  ENOTFOUND: 'site not found',
  EAI_AGAIN: 'site not found (DNS lookup failed, may be temporary)',
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset by the site',
  CERT_HAS_EXPIRED: 'security certificate expired',
  ERR_TLS_CERT_ALTNAME_INVALID: 'security certificate is for a different site',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'security certificate not trusted',
  SELF_SIGNED_CERT_IN_CHAIN: 'security certificate not trusted',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'security certificate not trusted',
  ERR_INVALID_URL: 'invalid url'
}

// Codes that mean the site was too slow to connect, which is a timeout too
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'])

/*************************************************************
fetchHtml(url, { timeoutMs, maxBytes })
Functionality: Downloads a page's html from the web.
  - Gives up after timeoutMs. The timer covers the whole request:
    connecting, redirects, and reading the page.
  - Only reads html. A pdf or image is turned away after its headers
    arrive, so its content is never downloaded.
  - Stops reading a page bigger than maxBytes.

IN: url string
    timeoutMs - most time the page may take (default FETCH_LIMITS.timeoutMs)
    maxBytes  - biggest page to read (default FETCH_LIMITS.maxBytes)
OUT: fetch result obj (see createFetchResult). error is null on
     success, otherwise a message saying what went wrong.
*************************************************************/
export async function fetchHtml (url, { timeoutMs = FETCH_LIMITS.timeoutMs, maxBytes = FETCH_LIMITS.maxBytes } = {}) {
  const { text, ...result } = await fetchText(url, { accept: ACCEPT, contentTypes: HTML_TYPES, timeoutMs, maxBytes })
  return { ...createFetchResult(url), ...result, html: text }
}

/*************************************************************
fetchText(url, { accept, contentTypes, timeoutMs, maxBytes })
Functionality: The download itself, shared by fetchHtml and by
  robots.txt (src/crawl/robotsChecker.js). Same timeout, size cap and
  readable errors as fetchHtml, but the caller says which content
  types it reads.

IN: url string
    accept       - the Accept header to send (default any type)
    contentTypes - media types to read, e.g. ['text/html']. null reads
                   any type. Others are turned away as notHtml.
    timeoutMs    - most time the request may take (default FETCH_LIMITS.timeoutMs)
    maxBytes     - biggest response to read (default FETCH_LIMITS.maxBytes)
OUT: { requestedUrl, finalUrl, statusCode, contentType, text, error, failure }
     the same fields as createFetchResult, with the response in text
     instead of html (null on failure)
*************************************************************/
export async function fetchText (url, {
  accept = '*/*',
  contentTypes = null,
  timeoutMs = FETCH_LIMITS.timeoutMs,
  maxBytes = FETCH_LIMITS.maxBytes
} = {}) {
  const result = createTextResult(url)

  // One signal for the whole request. When the time is up it cancels
  // whatever is in progress, and the await below it rejects with a TimeoutError.
  const signal = AbortSignal.timeout(timeoutMs)

  let response = null
  try {
    response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: accept }, signal })
  } catch (error) {
    // no response exists here, so there is no status code
    return recordError(result, error, timeoutMs)
  }

  result.finalUrl = response.url
  result.statusCode = response.status
  result.contentType = response.headers.get('content-type')

  if (!response.ok) {
    await discardBody(response)
    result.error = `Response failed: ${response.status} ${response.statusText}`
    return result
  }

  if (!isAccepted(result.contentType, contentTypes)) {
    await discardBody(response)
    result.failure = FETCH_STATUS.NOT_HTML
    result.error = `Not a web page: ${mediaType(result.contentType)}`
    return result
  }

  // Content-Length is only the size the site claims, and is often missing,
  // so readBody counts the real size too. Checking it here just stops early.
  const declaredSize = Number(response.headers.get('content-length'))
  if (declaredSize > maxBytes) {
    await discardBody(response)
    result.error = tooLarge(maxBytes)
    return result
  }

  try {
    const text = await readBody(response, maxBytes)
    if (text === null) {
      result.error = tooLarge(maxBytes)
      return result
    }
    result.text = text
  } catch (error) {
    // The connection dropped or the timer ran out partway through the page
    return recordError(result, error, timeoutMs)
  }

  return result
}

/*************************************************************
readBody(response, maxBytes)
Reads the page a piece (chunk) at a time, adding up the bytes, and
stops as soon as the total goes over maxBytes. response.text() would
read the whole thing into memory first, however big it is.

OUT: the page as text, or null if it was too big
*************************************************************/
async function readBody (response, maxBytes) {
  if (!response.body) return ''

  const reader = response.body.getReader()
  // Pages are decoded as utf-8, the same as response.text() does.
  // stream: true keeps a character split across two chunks in one piece.
  const decoder = new TextDecoder()
  let text = ''
  let size = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break

    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel() // stop downloading the rest
      return null
    }
    text += decoder.decode(value, { stream: true })
  }

  return text + decoder.decode() // whatever was still waiting for the rest of a character
}

/*************************************************************
recordError(result, error, timeoutMs)
Fills in result.error (and result.failure for a timeout) from an
error thrown while fetching or reading the page.
*************************************************************/
function recordError (result, error, timeoutMs) {
  if (isTimeout(error)) {
    result.failure = FETCH_STATUS.TIMED_OUT
    result.error = `Timed out after ${timeoutMs / 1000} s`
  } else {
    result.error = describeFetchError(error)
  }
  return result
}

function isTimeout (error) {
  return error.name === 'TimeoutError' || TIMEOUT_CODES.has(error.cause?.code)
}

/*************************************************************
describeFetchError(error)
Functionality: Turns an error from fetch into a readable message.
  fetch reports every network problem as a TypeError saying only
  "fetch failed". The real reason is in error.cause, which usually
  has a code like ENOTFOUND (no such site) or ECONNREFUSED.

IN:  error thrown by fetch
OUT: e.g. "Fetch failed: site not found (ENOTFOUND)"
*************************************************************/
export function describeFetchError (error) {
  const cause = error.cause
  if (!cause) return `Fetch failed: ${error.message}`

  const code = cause.code
  if (!code) return `Fetch failed: ${cause.message}`

  // openssl's own messages are unreadable ("802151F2...:error:0A00010B:SSL routines:..."),
  // so every ERR_SSL_ code gets one plain description; the code says which problem it was
  const description = NETWORK_ERRORS[code] ?? (code.startsWith('ERR_SSL_') ? 'secure connection (https) failed' : cause.message)
  return `Fetch failed: ${description} (${code})`
}

// null contentTypes reads anything. A response with no content type is
// let through too: the parser will find out what it is.
function isAccepted (contentType, contentTypes) {
  return contentTypes === null || contentType === null || contentTypes.includes(mediaType(contentType))
}

// "Text/HTML; charset=utf-8" -> "text/html"
function mediaType (contentType) {
  return contentType.split(';')[0].trim().toLowerCase()
}

function tooLarge (maxBytes) {
  return `Page too large: over ${maxBytes.toLocaleString('en-US')} bytes`
}

// Tells fetch the body won't be read, so the download stops and the
// connection is freed instead of waiting to be cleaned up later
async function discardBody (response) {
  try {
    await response.body?.cancel()
  } catch {
    // nothing useful to do if cancelling fails
  }
}

/*************************************************************
createFetchResult(url)
The object every way of getting html returns:
  requestedUrl - the url that was asked for
  finalUrl     - the url after redirects (links are resolved against this)
  statusCode   - HTTP status (200, 404, ...), null if there was no response
  contentType  - e.g. "text/html; charset=utf-8"
  html         - the page's html, null on failure
  fromCache    - true when the html came from the dev cache
  error        - null on success, otherwise what went wrong
  failure      - which kind of failure it was, when it's one with its own
                 fetchStatus (FETCH_STATUS.TIMED_OUT or NOT_HTML). null for
                 success and for every other failure (those are "failed").
*************************************************************/
export function createFetchResult (url) {
  return {
    requestedUrl: url,
    finalUrl: null,
    statusCode: null,
    contentType: null,
    html: null,
    fromCache: false,
    error: null,
    failure: null
  }
}

// fetchText's result: createFetchResult's fields, with text in place of html
function createTextResult (url) {
  return {
    requestedUrl: url,
    finalUrl: null,
    statusCode: null,
    contentType: null,
    text: null,
    error: null,
    failure: null
  }
}
