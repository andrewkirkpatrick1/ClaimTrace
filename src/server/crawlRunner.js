import { crawl as realCrawl, CRAWL_DEFAULTS } from '../crawl/crawler.js'
import { createRateLimiter } from '../crawl/rateLimiter.js'
import { createInvestigation, INVESTIGATION_STATUS, STOP_REASON } from '../models/investigation.js'
import { addInvestigation, markRunning, finishCrawl, failInvestigation } from '../db/investigationStore.js'

/*************************************************************
Crawl runner
Runs the server's crawls in the background. A crawl takes up to a
minute and a half, far too long to keep a web request waiting, so
the server saves the investigation, answers with its id straight
away, and the runner does the crawl afterwards. The page asks how
it's going (progressOf) until it's done, then reads the saved result.

Crawls run one at a time, in the order they were asked for, and
the rest wait in line. Two crawls at once could both visit the same
site, and the rate limiter isn't built for that: both would wait
their second and then ask the site at the same moment. One at a
time, with one rate limiter shared by every crawl, keeps ClaimTrace
polite to every site, and a crawl that starts right after another
one finished on the same site still waits its turn.

Everything is kept in memory in this one process: the line, and how
far the running crawl has got. If the server stops, a crawl stops
with it; the database still says queued or running, and the server
marks those interrupted when it starts again (markUnfinishedInterrupted).
A server told to stop calls stop() first, so no new crawl starts while
it shuts down, and marks them itself on the way out.
*************************************************************/

export const RUNNER_LIMITS = Object.freeze({
  maxWaiting: 5 // crawls that can wait in line, not counting the one running
})

const SHUTTING_DOWN = 'The server is shutting down. Try again in a minute.'

/*************************************************************
createCrawlRunner({ db, maxWaiting, limits, crawlOptions, crawl, now, onEvent })
Functionality: Makes a runner that crawls in the background and
  saves each crawl in db.

IN:  db           - database handle from openDatabase
     maxWaiting   - most crawls waiting in line (default 5)
     limits       - { maxPages, timeLimitMs } for every crawl (default
                    CRAWL_DEFAULTS: 25 pages, 90 s). Visitors can't
                    change them; tests make them smaller.
     crawlOptions - passed on to crawl(): the server passes none, tests
                    pass a fake getHtml, robots and rateLimiter.
                    robots isn't shared: crawl() makes a fresh checker
                    for each crawl, so robots.txt is read fresh.
                    rateLimiter is: one for all of this runner's crawls
                    (a new createRateLimiter() unless one is given).
     crawl        - the crawl function (default the real one; tests
                    swap it for one that throws)
     now          - clock for the times saved in the database and for
                    progress's elapsedMs (default the current time;
                    tests pass a fake)
     onEvent      - told when a crawl starts, finishes or goes wrong,
                    for log lines (the runner prints nothing itself):
                      { type: 'started', id, url }
                      { type: 'finished', id, status, pages }
                      { type: 'error', id, error }
OUT: { submit, progressOf, idle, stop }
*************************************************************/
export function createCrawlRunner ({
  db,
  maxWaiting = RUNNER_LIMITS.maxWaiting,
  limits = {},
  crawlOptions = {},
  crawl = realCrawl,
  now = () => new Date(),
  onEvent = () => {}
}) {
  const { maxPages = CRAWL_DEFAULTS.maxPages, timeLimitMs = CRAWL_DEFAULTS.timeLimitMs } = limits
  const rateLimiter = crawlOptions.rateLimiter ?? createRateLimiter()

  const waiting = [] //  { id, url, depth } for each crawl in line, first in line first
  let current = null //  { id, startedAt, pagesFetched, pagesWaiting } for the crawl that's running
  let claimed = 0 //     spots in line taken by submits still saving their row
  let running = false // true while the loop is working through the line
  let loop = null //     the loop's promise, for idle()
  let stopping = false // true once stop() has been called

  // A log line that throws mustn't stop the crawls, so onEvent's errors are ignored
  const report = event => {
    try {
      onEvent(event)
    } catch {}
  }

  /*************************************************************
  submit({ url, depth })
  Functionality: Saves a queued investigation, puts its crawl at the
    back of the line, and starts the line moving if it isn't already.
    url and depth must already be checked (see the server's validation).

    A submit to an empty runner starts its crawl straight away, so it
    comes back running rather than queued.

  OUT: { accepted: true, id, status, queuePosition } - queuePosition is
         1 for the next in line, null when it's running already
       { accepted: false, reason } - the line is full; nothing was saved
       { accepted: false, reason } - the runner has been stopped. Nothing
         was saved, unless stop() came while this submit was saving its
         row: that row stays queued, for the stopping server to mark
         interrupted with the rest
  *************************************************************/
  async function submit ({ url, depth }) {
    if (stopping) return { accepted: false, reason: SHUTTING_DOWN }
    // The spot is claimed BEFORE the await below: while one submit waits for
    // its row to be saved, another can run, and it must see this spot as taken
    if (waiting.length + claimed >= maxWaiting) {
      return { accepted: false, reason: `Too many investigations are waiting (${maxWaiting}). Try again in a minute.` }
    }

    claimed++
    let id
    try {
      const investigation = createInvestigation({
        startUrl: url, maxDepth: depth, maxPages, timeLimitMs, status: INVESTIGATION_STATUS.QUEUED, now: now()
      })
      id = await addInvestigation(db, investigation)
    } finally {
      claimed-- // the spot is either in waiting now, or wasn't needed after all
    }
    // stop() may have come while the row was being saved: it stays queued
    if (stopping) return { accepted: false, reason: SHUTTING_DOWN }

    waiting.push({ id, url, depth })
    startLoop()

    const queuePosition = queuePositionOf(id)
    const status = queuePosition === null ? INVESTIGATION_STATUS.RUNNING : INVESTIGATION_STATUS.QUEUED
    return { accepted: true, id, status, queuePosition }
  }

  /*************************************************************
  progressOf(id)
  Functionality: How far a queued or running crawl has got.

  OUT: { queuePosition, pagesFetched, pagesWaiting, maxPages, elapsedMs }
         queuePosition - place in line (1 = next), null once running
         pagesFetched  - pages fetched so far (counts toward maxPages)
         pagesWaiting  - pages found and not fetched yet, the one being
                         fetched now included, so pagesFetched +
                         pagesWaiting is every page found so far (it can
                         go past maxPages: the crawl stops at the cap)
         elapsedMs     - how long it has been running, by the server's
                         clock (a visitor's clock could be off), or
                         null while it's waiting in line
       or null if this runner has no such crawl waiting or running:
       it has finished (the saved investigation says how it went) or
       was never submitted here
  *************************************************************/
  function progressOf (id) {
    if (current?.id === id) {
      const { pagesFetched, pagesWaiting, startedAt } = current
      return { queuePosition: null, pagesFetched, pagesWaiting, maxPages, elapsedMs: now() - startedAt }
    }
    const queuePosition = queuePositionOf(id)
    if (queuePosition === null) return null
    return { queuePosition, pagesFetched: 0, pagesWaiting: 0, maxPages, elapsedMs: null }
  }

  // Place in line (1 = next), or null if it isn't waiting. Kept apart from
  // progressOf so submit can use it without reading the clock.
  function queuePositionOf (id) {
    const index = waiting.findIndex(job => job.id === id)
    return index === -1 ? null : index + 1
  }

  /*************************************************************
  idle()
  Functionality: Resolves once nothing is running or waiting in line
    (straight away if nothing is). For tests and for shutting down.
  *************************************************************/
  async function idle () {
    while (running) await loop
  }

  // Starts working through the line, unless that's already happening
  function startLoop () {
    if (!running) loop = runLoop()
  }

  // running is set and cleared without an await in between it and the check
  // of the line, so a submit can never land in the gap where the loop has
  // seen an empty line but isn't marked as stopped yet
  async function runLoop () {
    running = true
    try {
      while (waiting.length > 0) await runOne(waiting.shift())
    } finally {
      running = false
    }
  }

  // Runs one crawl and saves it. Never throws: whatever goes wrong is saved
  // as a failed investigation and reported, and the next crawl still runs.
  async function runOne ({ id, url, depth }) {
    // The same time is saved as started_at and used for elapsedMs. Until crawl()
    // first reports, the start page is the one page waiting.
    const startedAt = now()
    current = { id, startedAt, pagesFetched: 0, pagesWaiting: 1 }
    try {
      await markRunning(db, id, { now: startedAt })
      report({ type: 'started', id, url })

      const result = await crawl(url, {
        ...crawlOptions,
        maxDepth: depth,
        maxPages,
        timeLimitMs,
        rateLimiter,
        onProgress: ({ fetched, waiting: pagesWaiting }) => {
          current.pagesFetched = fetched
          current.pagesWaiting = pagesWaiting
        }
      })
      await finishCrawl(db, id, result)
      report({ type: 'finished', id, status: result.investigation.status, pages: result.pages.length })
    } catch (error) {
      report({ type: 'error', id, error })
      try {
        await failInvestigation(db, id, { stopReason: STOP_REASON.ERROR, now: now() })
      } catch (failError) {
        report({ type: 'error', id, error: failError }) // the database itself is in trouble
      }
    } finally {
      current = null
    }
  }

  /*************************************************************
  stop()
  Functionality: For a server that's shutting down. Empties the line
    and turns away every submit from now on, so no new crawl starts.
    The running crawl isn't stopped: crawl() can't be told to stop
    part way. It carries on, and is saved as usual if it finishes
    before the server is gone. The crawls taken out of the line stay
    queued in the database; the server marks them interrupted
    (markUnfinishedInterrupted) before it exits.
  *************************************************************/
  function stop () {
    stopping = true
    waiting.length = 0
  }

  return { submit, progressOf, idle, stop }
}
