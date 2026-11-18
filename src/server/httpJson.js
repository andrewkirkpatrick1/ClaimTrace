/*************************************************************
HTTP with JSON
The small pieces a framework like Express would otherwise provide:
reading a request's JSON body safely, sending a JSON response, and
an error that knows which status code it means. Nothing here knows
about investigations; that's api.js.

node:http hands over a request as a stream of bytes, and leaves the
rest to us: how much to accept, what the bytes mean, and what to
answer when they're wrong.
*************************************************************/

export const HTTP_LIMITS = Object.freeze({
  // A request to start an investigation is under 200 bytes, and the longest
  // allowed url is 2 KB. Anything bigger is a mistake or an attack.
  maxBodyBytes: 10 * 1024
})

/*************************************************************
HttpError(status, message, headers)
An error that's the visitor's to see: the server answers with its
status code and { "error": message }, plus any headers. Anything
thrown that isn't an HttpError is a bug in the server, and the
visitor only sees "Something went wrong" (see api.js).
*************************************************************/
export class HttpError extends Error {
  constructor (status, message, headers = {}) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.headers = headers
  }
}

/*************************************************************
readJsonBody(req, { maxBytes })
Functionality: Reads a request's body and parses it as JSON.
  Throws an HttpError for each way that can go wrong:
    415 - Content-Type isn't application/json (parameters like
          "; charset=utf-8" are fine)
    413 - the body is bigger than maxBytes. Content-Length is checked
          before reading anything; a body sent without one (in chunks)
          is counted as it arrives, and reading stops as soon as it's
          too big, so nobody can make the server hold a huge body
    400 - the body is empty, isn't UTF-8 text, or isn't valid JSON
  A 413 also closes the connection: the rest of that body may still
  be on its way, and mustn't be read as the start of a next request.

IN:  req      - the request (node:http IncomingMessage)
     maxBytes - the most bytes accepted (default HTTP_LIMITS.maxBodyBytes)
OUT: the parsed JSON (any JSON value)
*************************************************************/
export async function readJsonBody (req, { maxBytes = HTTP_LIMITS.maxBodyBytes } = {}) {
  // "application/json; charset=utf-8" -> "application/json". Media types ignore case.
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') {
    throw new HttpError(415, 'Send the request body as JSON, with the header Content-Type: application/json')
  }

  const declared = Number(req.headers['content-length'])
  if (declared > maxBytes) throw tooLarge(maxBytes)

  const bytes = await readBytes(req, maxBytes)

  let text
  try {
    // fatal: bytes that aren't UTF-8 throw, instead of quietly becoming '�'
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new HttpError(400, 'The request body isn\'t UTF-8 text')
  }

  if (text.trim() === '') throw new HttpError(400, 'The request body is empty: it should be JSON')
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new HttpError(400, `The request body isn't valid JSON (${error.message})`)
  }
}

/*************************************************************
sendJson(res, status, body, headers)
Functionality: Sends body as JSON, indented like --json files so it
  reads well in a terminal, with these headers on every response:
    Content-Type: application/json; charset=utf-8
    Content-Length            - how many bytes follow
    Cache-Control: no-store   - the page asks for the same investigation
                                every second while it crawls; a cached
                                answer would freeze its progress
    X-Content-Type-Options: nosniff - browsers must take the
                                Content-Type as given, never guess
  plus any headers passed in (Location, Allow, Retry-After...).
*************************************************************/
export function sendJson (res, status, body, headers = {}) {
  const text = JSON.stringify(body, null, 2) + '\n'
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  })
  res.end(text)
}

function tooLarge (maxBytes) {
  return new HttpError(413, `The request body is too big: the most is ${maxBytes / 1024} KB`, { Connection: 'close' })
}

// Collects the body's bytes, giving up (413) as soon as there are more than maxBytes.
// Listening to the events directly, rather than with for await, lets it stop
// collecting without destroying the connection: the 413 still has to be sent on it.
function readBytes (req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0

    const onData = chunk => {
      size += chunk.length
      if (size > maxBytes) {
        stopListening()
        req.resume() // let the rest arrive and be thrown away, so the sender can finish and read the 413
        reject(tooLarge(maxBytes))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      stopListening()
      resolve(Buffer.concat(chunks))
    }
    // The sender hung up part way through, or the connection broke. Node reports
    // that as an 'error' (aborted), then 'close'. Either way the body never came:
    // that's the visitor's connection, not a bug here, so it's a 400, not a 500.
    const onCutOff = () => {
      stopListening()
      reject(new HttpError(400, 'The request body was cut off before it ended'))
    }
    const stopListening = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onCutOff)
      req.off('close', onCutOff)
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onCutOff)
    req.on('close', onCutOff)
  })
}
