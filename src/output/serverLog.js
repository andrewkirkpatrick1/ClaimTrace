/*************************************************************
Server log
The server's log lines: one per request (except the page's progress
checks, see shouldLog), per crawl starting or finishing, and per step
of starting up and shutting down. Each starts
with the time, so a log read later says when things happened:

  2026-11-19T14:03:30.101Z  POST /api/investigations 202 3 ms
  2026-11-19T14:03:30.102Z  crawl 7 started: https://www.example.com/story
  2026-11-19T14:03:49.880Z  crawl 7 finished: done, 19 pages

Ordinary lines go to stdout and errors (with their stack, which says
where in the code they came from) to stderr. Hosting services show
both in their log viewers, and keep them apart.

The rest of the server only reports events ({ type: 'request', ... });
this is the one place that turns them into text, as consolePrinter.js
is for the command line.
*************************************************************/

/*************************************************************
formatServerEvent(event, time)
Functionality: Turns one event into a log line. Pure: it doesn't
  print or read the clock, so the tests can check every line.

IN:  event - one of:
       { type: 'listening', url, dbPath }
       { type: 'swept', count }          unfinished crawls marked at startup
       { type: 'request', method, path, status, ms }
       { type: 'started', id, url }
       { type: 'finished', id, status, pages }
       { type: 'error', id, error }      id only for a crawl's errors
       { type: 'stopping', signal }
       { type: 'stopped', interrupted }  unfinished crawls marked on the way out
     time  - a Date, written at the start of the line
OUT: { stream: 'stdout' | 'stderr', text } - text has no line break at the end
*************************************************************/
export function formatServerEvent (event, time) {
  const stream = event.type === 'error' ? 'stderr' : 'stdout'
  return { stream, text: `${time.toISOString()}  ${describe(event)}` }
}

// GET /api/investigations/<id>, the address the page asks for progress
const ONE_INVESTIGATION = /^\/api\/investigations\/[^/]+$/

/*************************************************************
shouldLog(event)
Functionality: Whether an event gets a log line. Every one does,
  except a successful (200) GET of one investigation: the page asks
  for one about once a second while its crawl runs, and a line for
  each would bury everything else. The crawl's own started and
  finished lines still say what happened, and a GET of an
  investigation that isn't there (404) or that fails (500) is still
  logged.

IN:  event - see formatServerEvent
OUT: true or false
*************************************************************/
export function shouldLog (event) {
  // Only request events have a method, so no need to check the type as well
  const isProgressCheck = event.method === 'GET' && event.status === 200 && ONE_INVESTIGATION.test(event.path)
  return !isProgressCheck
}

/*************************************************************
logServerEvent(event, { now, stdout, stderr })
Functionality: Prints one event's log line, stamped with the time now.

IN:  event  - see formatServerEvent
     now    - clock (default the current time)
     stdout, stderr - where to write (default the process's own)
*************************************************************/
export function logServerEvent (event, { now = () => new Date(), stdout = process.stdout, stderr = process.stderr } = {}) {
  const { stream, text } = formatServerEvent(event, now())
  const out = stream === 'stderr' ? stderr : stdout
  out.write(text + '\n')
}

function describe (event) {
  switch (event.type) {
    case 'listening':
      return `listening on ${event.url} (database ${event.dbPath})`
    case 'swept':
      return `marked ${unfinished(event.count)} as interrupted: the server stopped last time before they finished`
    case 'request':
      return `${event.method} ${event.path} ${event.status} ${event.ms} ms`
    case 'started':
      return `crawl ${event.id} started: ${event.url}`
    case 'finished':
      return `crawl ${event.id} finished: ${event.status}, ${count(event.pages, 'page')}`
    case 'error': {
      // The stack starts with the message, then says where it was thrown
      const details = event.error?.stack ?? String(event.error)
      return event.id === undefined ? `error: ${details}` : `error in crawl ${event.id}: ${details}`
    }
    case 'stopping':
      return `stopping (${event.signal}): no new requests or crawls`
    case 'stopped':
      return event.interrupted === 0 ? 'stopped' : `stopped: marked ${unfinished(event.interrupted)} as interrupted`
    default:
      return `${event.type}: ${JSON.stringify(event)}` // an event added elsewhere and forgotten here
  }
}

function unfinished (number) {
  return number === 1 ? '1 unfinished investigation' : `${number} unfinished investigations`
}

function count (number, noun) {
  return `${number} ${noun}${number === 1 ? '' : 's'}`
}
