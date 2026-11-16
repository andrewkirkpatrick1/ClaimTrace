/*************************************************************
Investigation
One crawl, started from one url. The crawler creates one when it
starts and finishes it with the crawl's results when it stops.
*************************************************************/

export const INVESTIGATION_STATUS = Object.freeze({
  RUNNING: 'running',
  DONE: 'done', //     the crawl ran (some pages may still have failed)
  FAILED: 'failed' //  the starting page itself couldn't be fetched
})

// Why the crawl stopped
export const STOP_REASON = Object.freeze({
  COMPLETE: 'complete', //   every page within maxDepth was visited
  PAGE_CAP: 'pageCap', //    hit maxPages with pages still waiting
  TIME_LIMIT: 'timeLimit' // ran out of time (timeLimitMs) with pages still waiting
})

/*************************************************************
createInvestigation({ startUrl, maxDepth, maxPages, timeLimitMs, now })

  startUrl     - the article the crawl starts from
  maxDepth     - how many links away from the start to go (1 or 2 in v1)
  maxPages     - page cap: the most pages the crawl will fetch
  timeLimitMs  - no new page is started after this many milliseconds
  status       - running, done or failed
  startedAt    - ISO time the crawl started
  finishedAt   - ISO time it finished, null while running
  pagesFetched - how many fetches were made (counts toward maxPages)
  unfollowed   - pages that were found but not visited because of the
                 page cap or the time limit
  waitedMs     - time spent waiting between requests to the same site
                 (rate limiting), in milliseconds
  stopReason   - why the crawl stopped (STOP_REASON), null while running

  now is the current time, it can be passed in for tests
*************************************************************/
export function createInvestigation ({ startUrl, maxDepth, maxPages, timeLimitMs, now = new Date() }) {
  return {
    startUrl,
    maxDepth,
    maxPages,
    timeLimitMs,
    status: INVESTIGATION_STATUS.RUNNING,
    startedAt: now.toISOString(),
    finishedAt: null,
    pagesFetched: 0,
    unfollowed: 0,
    waitedMs: 0,
    stopReason: null
  }
}

/*************************************************************
finishInvestigation(investigation, { status, pagesFetched, unfollowed, waitedMs, stopReason, now })
Returns a copy of the investigation marked as finished, with the
crawl's results. The original is left unchanged.
*************************************************************/
export function finishInvestigation (investigation, {
  status = INVESTIGATION_STATUS.DONE,
  pagesFetched = investigation.pagesFetched,
  unfollowed = investigation.unfollowed,
  waitedMs = investigation.waitedMs,
  stopReason = STOP_REASON.COMPLETE,
  now = new Date()
} = {}) {
  return {
    ...investigation,
    status,
    finishedAt: now.toISOString(),
    pagesFetched,
    unfollowed,
    waitedMs,
    stopReason
  }
}
