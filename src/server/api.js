import http from 'node:http'
import { HttpError, readJsonBody, sendJson } from './httpJson.js'
import { validateInvestigationRequest, readInvestigationId } from './requestValidation.js'
import { loadCrawl, listInvestigations } from '../db/investigationStore.js'
import { PUBLIC_DIR, VENDOR_FILES, resolvePublicFile, readStaticFile, sendBytes, notFound } from './staticFiles.js'

/*************************************************************
API
ClaimTrace's web server: the graph page's files (staticFiles.js),
and the web API, three endpoints, all JSON.

  POST /api/investigations        start one: { "url": "...", "depth": 2 }
       -> 202 Accepted, Location: /api/investigations/7, { id, status, queuePosition }
  GET  /api/investigations/7      one investigation, with its progress while it runs
       -> 200 { investigation, progress, pages, links }
  GET  /api/investigations        every saved investigation, newest first
       -> 200 { investigations: [...] }

Every error is { "error": "a sentence" } with its status code:
  400 bad JSON or bad values, 404 nothing there, 405 wrong method
  (with Allow), 413 body too big, 415 body not JSON, 503 too many
  crawls waiting (with Retry-After), 500 a bug on our side.

A crawl takes up to a minute and a half, so POST doesn't wait for it:
it hands the crawl to the crawl runner (crawlRunner.js) and answers
202 Accepted, "taken on, not done yet", with Location saying where to
look. The page then asks GET /api/investigations/7 until its status
is done or failed.
*************************************************************/

const INVESTIGATIONS = '/api/investigations'

// How long a visitor turned away by a full line should wait before trying again
export const RETRY_AFTER_SECONDS = 60

/*************************************************************
The routes. Each pattern is matched against the path (without its
query string); what a pattern's ( ) captures is passed to the
handler as params. A handler returns { status, body, headers } or
throws an HttpError.

The two investigations routes share a path, so they're told apart by
method. A path that matches but with another method (DELETE, PUT...)
gets 405 and an Allow header listing the methods it does take.

Every other path is a file: /vendor/<name> a library from npm, and
anything else outside /api/ a file in public/ (/ is the page itself).
The page files' pattern leaves out /api/ and /vendor/, so no path is
matched by two routes, and a mistyped API path is still a JSON 404.
*************************************************************/
const ROUTES = [
  { method: 'GET', pattern: /^\/api\/investigations$/, handler: listAll },
  { method: 'POST', pattern: /^\/api\/investigations$/, handler: startInvestigation },
  { method: 'GET', pattern: /^\/api\/investigations\/([^/]+)$/, handler: showInvestigation },
  { method: 'GET', pattern: /^\/vendor\/([^/]+)$/, handler: vendorFile },
  // (?!...) "not followed by": any path, unless it starts /api or /vendor/
  { method: 'GET', pattern: /^\/(?!api(\/|$)|vendor\/)/, handler: publicFile }
]

/*************************************************************
createApiHandler({ db, runner, onEvent, publicDir, vendorFiles })
Functionality: Makes the function node:http calls for every request.
  It finds the route, runs it and sends its answer: a file's bytes as
  they are, anything else as JSON. It never throws:
  an HttpError becomes its status and message, and anything else (a
  bug, a database that fails) becomes a 500 saying only "Something
  went wrong on the server." The real error goes to onEvent, never to
  the visitor: its message and stack would show how the server works
  inside.

IN:  db      - database handle from openDatabase
     runner  - from createCrawlRunner, sharing that db
     onEvent - told about every request and every unexpected error,
               for log lines (nothing here prints):
                 { type: 'request', method, path, status, ms }
                 { type: 'error', error }
     publicDir   - folder the page's files are sent from (default
                   public/ in the project; tests use their own)
     vendorFiles - /vendor/<name> -> file (default VENDOR_FILES)
OUT: async (req, res) => { ... }
*************************************************************/
export function createApiHandler ({ db, runner, onEvent = () => {}, publicDir = PUBLIC_DIR, vendorFiles = VENDOR_FILES }) {
  // A log line that throws mustn't break the answer
  const report = event => {
    try {
      onEvent(event)
    } catch {}
  }

  return async function handleRequest (req, res) {
    const startedAt = performance.now()
    // Split off the query string by hand: new URL() would read a path
    // starting with // as a host name ("//api/x" -> host "api")
    const path = req.url.split('?')[0]

    try {
      const { handler, params } = findRoute(req.method, path)
      const { status, body, bytes, headers } = await handler({ req, path, params, db, runner, publicDir, vendorFiles })
      if (bytes) sendBytes(res, status, bytes, headers)
      else sendJson(res, status, body, headers)
    } catch (error) {
      sendError(res, error, report)
    }

    report({ type: 'request', method: req.method, path, status: res.statusCode, ms: Math.round(performance.now() - startedAt) })
  }
}

/*************************************************************
createApiServer({ db, runner, onEvent })
Functionality: An http.Server that answers with createApiHandler.
  It isn't listening yet: whoever starts it picks the port
  (server.listen(port)), so tests can use any free one.
*************************************************************/
export function createApiServer (options) {
  return http.createServer(createApiHandler(options))
}

// The route for this method and path, with what its pattern captured. Throws a
// 404 if no route has this path, a 405 if routes have it but not with this method.
function findRoute (method, path) {
  const forPath = ROUTES.filter(route => route.pattern.test(path))
  if (forPath.length === 0) throw new HttpError(404, `There's nothing at ${path}`)

  const route = forPath.find(candidate => candidate.method === method)
  if (!route) {
    const allowed = forPath.map(candidate => candidate.method).join(', ')
    throw new HttpError(405, `${method} isn't allowed on ${path} (only ${allowed})`, { Allow: allowed })
  }

  return { handler: route.handler, params: path.match(route.pattern).slice(1) }
}

// Nothing has been sent when this runs: handlers return their answer rather than
// writing it, and sendJson builds the whole JSON before writing anything
function sendError (res, error, report) {
  if (error instanceof HttpError) {
    sendJson(res, error.status, { error: error.message }, error.headers)
    return
  }
  report({ type: 'error', error })
  sendJson(res, 500, { error: 'Something went wrong on the server.' })
}

// POST /api/investigations: check the request, hand the crawl to the runner,
// and answer at once with where to follow it
async function startInvestigation ({ req, runner }) {
  const checked = validateInvestigationRequest(await readJsonBody(req))
  if (!checked.ok) throw new HttpError(400, checked.error)

  const answer = await runner.submit(checked.request)
  if (!answer.accepted) throw new HttpError(503, answer.reason, { 'Retry-After': String(RETRY_AFTER_SECONDS) })

  const { id, status, queuePosition } = answer
  return { status: 202, headers: { Location: `${INVESTIGATIONS}/${id}` }, body: { id, status, queuePosition } }
}

// GET /api/investigations/<id>: the saved investigation, with progress from the
// runner while it's queued or running (null once it's finished). A failed
// investigation is still 200: the request worked, the failure is what it found.
async function showInvestigation ({ params: [idText], db, runner }) {
  const id = readInvestigationId(idText)
  const saved = id === null ? null : await loadCrawl(db, id)
  if (!saved) throw new HttpError(404, `No investigation with id ${idText}`)

  const { investigation, pages, links } = saved
  return { status: 200, body: { investigation, progress: runner.progressOf(id), pages, links } }
}

// GET /vendor/<name>: a library file, only if it's listed in vendorFiles.
// Object.hasOwn, not vendorFiles[name]: a name like "constructor" or
// "__proto__" must not find something every object has.
async function vendorFile ({ path, params: [name], vendorFiles }) {
  if (!Object.hasOwn(vendorFiles, name)) throw notFound(path)
  return readStaticFile(vendorFiles[name], path)
}

// GET /<anything else>: a file in publicDir, if the path names one there
// (resolvePublicFile keeps it inside publicDir)
async function publicFile ({ path, publicDir }) {
  const file = resolvePublicFile(path, publicDir)
  if (!file) throw notFound(path)
  return readStaticFile(file, path)
}

// GET /api/investigations: inside an object rather than a bare array, so fields
// like a total or paging can be added later without breaking anything that reads it
async function listAll ({ db }) {
  return { status: 200, body: { investigations: await listInvestigations(db) } }
}
