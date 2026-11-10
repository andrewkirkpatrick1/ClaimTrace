/*************************************************************
Investigation
One crawl, started from one url. The crawler (Milestone 3) creates
one, fills it with pages and links, then finishes it.
*************************************************************/

export const INVESTIGATION_STATUS = Object.freeze({
  RUNNING: 'running',
  DONE: 'done',
  FAILED: 'failed'
})

/*************************************************************
createInvestigation({ startUrl, maxDepth, maxPages, now })

  startUrl   - the article the crawl starts from
  maxDepth   - how many links away from the start to go (1 or 2 in v1)
  maxPages   - page cap: the most pages the crawl will fetch
  status     - running, done or failed
  startedAt  - ISO time the crawl started
  finishedAt - ISO time it finished, null while running

  now is the current time, it can be passed in for tests
*************************************************************/
export function createInvestigation ({ startUrl, maxDepth, maxPages, now = new Date() }) {
  return {
    startUrl,
    maxDepth,
    maxPages,
    status: INVESTIGATION_STATUS.RUNNING,
    startedAt: now.toISOString(),
    finishedAt: null
  }
}

// Returns a copy of the investigation marked as finished (done by default)
export function finishInvestigation (investigation, status = INVESTIGATION_STATUS.DONE, now = new Date()) {
  return {
    ...investigation,
    status,
    finishedAt: now.toISOString()
  }
}
