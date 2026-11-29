/*************************************************************
API client
The page's two requests to the server's API (src/server/api.js):
start an investigation, and read one back. Each turns whatever
happens (an answer, an error answer, no answer at all) into one plain
object, so the rest of the page never has to know about fetch,
status codes or JSON:

  { ok: true, status, body }             the server's JSON answer
  { ok: false, kind, status, message }   it didn't work, and why

  kind     - what the page should do about it:
               'refused'      the server said no to this request (a
                              bad url, too many waiting...): retrying
                              the same request won't help
               'notFound'     there's no such investigation (404)
               'serverError'  something went wrong on the server, or
                              between it and us (500, a proxy's 502):
                              worth trying again in a moment
               'unreachable'  no answer at all: the network is down,
                              the server isn't running, or it took
                              longer than REQUEST_TIMEOUT_MS
  status   - the HTTP status, or null when there was no answer
  message  - a sentence to show. The server's own { error } sentence
             when it sent one (they're written to be shown), else
             one written here.

fetch is passed in ({ fetch }) so the tests can hand in a fake one
that answers like the server would, with no server running.
*************************************************************/

// The server answers in milliseconds, so 10 s with no answer means it's in trouble.
// fetch on its own waits as long as the connection stays open.
export const REQUEST_TIMEOUT_MS = 10_000

const INVESTIGATIONS = '/api/investigations'

/*************************************************************
startInvestigation({ url, depth }, { fetch })
Functionality: POST /api/investigations, to start one.
  url and depth are sent as given: the server checks them, and its
  sentence says what's wrong.

OUT: { ok: true, status: 202, body: { id, status, queuePosition } }
     or { ok: false, kind, status, message }
*************************************************************/
export function startInvestigation ({ url, depth }, { fetch = globalThis.fetch } = {}) {
  return request(fetch, INVESTIGATIONS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, depth })
  })
}

/*************************************************************
getInvestigation(id, { fetch })
Functionality: GET /api/investigations/<id>, to see how it's going.

OUT: { ok: true, status: 200, body: { investigation, progress, pages, links } }
     or { ok: false, kind, status, message }
*************************************************************/
export function getInvestigation (id, { fetch = globalThis.fetch } = {}) {
  return request(fetch, `${INVESTIGATIONS}/${id}`, { method: 'GET' })
}

// One request, whatever happens turned into { ok, ... }. Never throws.
//
// fetch is called as a plain function, fetch(...), never as options.fetch(...):
// the browser's fetch only works when it's called on the window (or on nothing),
// and options.fetch(...) would call it on the options object ("Illegal invocation").
async function request (fetch, path, init) {
  let response
  try {
    response = await fetch(path, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (error) {
    return failure('unreachable', null, error.name === 'TimeoutError'
      ? 'The server took too long to answer. Try again in a moment.'
      : 'Couldn\'t reach the ClaimTrace server. Check your connection and try again.')
  }

  const body = await readJson(response)

  if (response.ok) {
    // A success the page can't read is as bad as an error
    if (body === undefined) return failure('serverError', response.status, 'The server\'s answer couldn\'t be read. Try again in a moment.')
    return { ok: true, status: response.status, body }
  }

  // The server's own sentence when it sent one; a proxy's error page is html, not JSON
  const sentence = typeof body?.error === 'string' ? body.error : null
  const { status } = response
  if (status === 404) return failure('notFound', status, sentence ?? 'There\'s no such investigation.')
  // 503 is the server's "too many waiting": its sentence says when to try again
  if (status >= 500 && status !== 503) return failure('serverError', status, sentence ?? `The server had a problem (${status}). Try again in a moment.`)
  return failure('refused', status, sentence ?? `The server turned the request down (${status}).`)
}

// The answer's JSON, or undefined when it isn't JSON (or the connection broke
// part way through the body)
async function readJson (response) {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

function failure (kind, status, message) {
  return { ok: false, kind, status, message }
}
