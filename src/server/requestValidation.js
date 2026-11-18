/*************************************************************
Request validation
Checks what a visitor sends before the server acts on it. Anything
from outside can be anything: a missing field, a number where a
string should be, a url that isn't a web page at all. These
functions turn it into exactly the values the rest of ClaimTrace
expects, or into a sentence saying what's wrong, which the API sends
back as { "error": "..." } and the page can show as it is.

They're pure: no database, no network, no HTTP. Reading the request
itself (its size, whether it's JSON) is the server's job; this
starts from the JSON it has already parsed.

Not checked yet (Milestone 9): whether a url points at this server's
own network (localhost, private or cloud-internal addresses). A name
can lead anywhere, so that needs a DNS lookup, and it'll go here.
*************************************************************/

export const REQUEST_LIMITS = Object.freeze({
  maxUrlLength: 2048, //            longer than any real article url
  depths: Object.freeze([1, 2]) //  how far a visitor can ask to crawl
})

const FIELDS = ['url', 'depth']
const EXAMPLE = '{"url": "https://...", "depth": 2}'

/*************************************************************
validateInvestigationRequest(body)
Functionality: Checks the body of a request to start an
  investigation, and reports the first problem it finds, always
  checking in the same order:
  1. body is a JSON object
  2. url: a string, trimmed, not empty, at most 2048 characters, a
     full http:// or https:// address, without a username or password
  3. depth: the number 1 or 2
  4. nothing else: other fields are refused rather than ignored, so a
     visitor who sends maxPages learns it can't be set

IN:  body - the request's parsed JSON (any value)
OUT: { ok: true, request: { url, depth } } - url in its standard form
       (new URL(...).href: lowercase scheme and host, spaces encoded)
     { ok: false, error } - error is a sentence for the visitor
*************************************************************/
export function validateInvestigationRequest (body) {
  // typeof null and typeof [] are both 'object', so they're checked by name
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return refuse(`The request body must be a JSON object, like ${EXAMPLE}`)
  }

  const url = checkUrl(body.url)
  if (url.error) return refuse(url.error)

  const depth = checkDepth(body.depth)
  if (depth.error) return refuse(depth.error)

  const unknown = Object.keys(body).filter(field => !FIELDS.includes(field))
  if (unknown.length > 0) {
    return refuse(`${unknown.map(field => `"${field}"`).join(', ')} can't be set: only "url" and "depth" can`)
  }

  return { ok: true, request: { url: url.value, depth: depth.value } }
}

/*************************************************************
readInvestigationId(text)
Functionality: Reads the id in /api/investigations/<id>. Only the
  plain way of writing a positive whole number counts, so each
  investigation has one address: '7' is 7, while '07', '7.0', '7e0',
  '0', '-7' and 'seven' aren't ids. Neither is a number too big for
  JavaScript to hold exactly. The server answers 404 for those: no
  investigation can have that id.

IN:  text - the part of the path after /api/investigations/
OUT: the id (a number), or null
*************************************************************/
export function readInvestigationId (text) {
  if (!/^[1-9]\d*$/.test(text)) return null
  const id = Number(text)
  return Number.isSafeInteger(id) ? id : null
}

// { value } when the url can be crawled, { error } saying why not
function checkUrl (value) {
  if (value === undefined) return { error: `"url" is missing: send the article's address, like ${EXAMPLE}` }
  if (typeof value !== 'string') return { error: '"url" must be text, like "https://..."' }

  // A pasted url often brings a space or a line break with it
  const text = value.trim()
  if (text === '') return { error: '"url" is empty: send the article\'s address' }
  if (text.length > REQUEST_LIMITS.maxUrlLength) {
    return { error: `"url" is too long (${text.length} characters, the most is ${REQUEST_LIMITS.maxUrlLength})` }
  }

  let parsed
  try {
    parsed = new URL(text)
  } catch {
    // Almost always a url pasted without its start, like example.com/story
    return { error: '"url" isn\'t a full web address: it should start with http:// or https://, like https://www.example.com/story' }
  }

  // javascript:, file:, ftp:, data: and mailto: urls all parse, but none is a
  // web page to crawl, and file: would mean reading this server's own files.
  // So do some urls missing their start: in localhost:3000, "localhost:" is
  // read as the scheme, which is why the message says what it starts with.
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: `"url" must start with http:// or https:// (this one starts with "${parsed.protocol}")` }
  }

  // They'd be sent on to the site with every request, and saved in the database
  if (parsed.username !== '' || parsed.password !== '') {
    return { error: '"url" can\'t contain a username or password' }
  }

  return { value: parsed.href }
}

// { value } when depth is one of REQUEST_LIMITS.depths, { error } saying why not.
// It must be a JSON number: the text "2" is refused rather than converted, so a
// page sending the wrong type finds out straight away.
function checkDepth (value) {
  const allowed = REQUEST_LIMITS.depths.join(' or ')
  if (value === undefined) return { error: `"depth" is missing: send ${allowed}, how many links away from the article to go` }
  if (!REQUEST_LIMITS.depths.includes(value)) {
    return { error: `"depth" must be the number ${allowed} (got ${JSON.stringify(value)})` }
  }
  return { value }
}

function refuse (error) {
  return { ok: false, error }
}
