import { processPage } from '../pipeline/processPage.js'
import { fetchHtml } from '../fetch/httpClient.js'
import { normalizeUrl } from '../url/normalizeUrl.js'
import { shouldFollow } from './scope.js'
import { createRobotsChecker } from './robotsChecker.js'
import { createRateLimiter } from './rateLimiter.js'
import { createPage, wasFetched, FETCH_STATUS } from '../models/page.js'
import {
  createInvestigation,
  finishInvestigation,
  INVESTIGATION_STATUS,
  STOP_REASON
} from '../models/investigation.js'

// A crawl should take about a minute. Real depth-2,
// 25-page crawls took 5-22 s, but 25 slow sites at the full 10 s timeout each
// would take over 4 minutes, so the time limit stops a crawl that's going badly.
export const CRAWL_DEFAULTS = Object.freeze({ maxDepth: 2, maxPages: 25, timeLimitMs: 90_000 })

/*************************************************************
crawl(startUrl, { maxDepth, maxPages, timeLimitMs, getHtml, robots, rateLimiter, now, onPage, onProgress, onWait })
Functionality: Breadth-first crawl from one article. Visits the start
  page (depth 0), then every page it links to (depth 1), then the
  pages those link to (depth 2), until maxDepth or the page cap.

  - Every page is fetched at most once, even when pages link to each
    other in a loop or the same page is linked from many places.
  - Every page that's fetched is kept, including ones that failed,
    so gaps in the trail stay visible.
  - Pages at maxDepth are fetched for their title and date, but their
    links aren't followed or recorded.
  - Two urls that redirect to the same page become one page, and a
    page already reached through a redirect isn't fetched again.
  - The page cap counts fetches, failed ones included.
  - Out-of-scope links (social media, pdfs, paper sites, see scope.js)
    become pages with status outOfScope as soon as they're found. They
    aren't fetched or queued, so they don't use up the page cap, and
    the link to them is kept. A page that only turns out to be out of
    scope after a redirect is marked the same way, and its links
    aren't followed.
  - robots.txt is checked right before each fetch (see robotsChecker.js).
    A page it disallows, or any page on a site whose robots.txt can't
    be read, becomes a page with status blockedByRobots, isn't fetched
    and doesn't use up the page cap. A redirect onto a disallowed page
    is marked the same way after the fetch.
  - Requests to the same host are spaced out (see rateLimiter.js): at
    least 1 s apart, or the site's robots.txt Crawl-delay if longer.
    Pages read from the dev cache weren't requested, so they don't
    count and don't wait. The crawl fetches one page at a time, so
    while it waits for one site, the whole crawl pauses.
  - The time limit (90 s) is checked before each page is started. A
    page already started is finished, so a crawl can run a few seconds
    past it. Pages still queued are counted as unfollowed, as with the
    page cap.

IN:  startUrl
     maxDepth    - links away from the start to go (default 2)
     maxPages    - most pages to fetch (default 25)
     timeLimitMs - no new page is started after this many milliseconds (default 90 s)
     getHtml     - how to get html: fetchHtml (default) or getCachedHtml
     robots      - robots.txt checker (default a new createRobotsChecker(),
                   which downloads robots.txt files; tests pass a fake)
     rateLimiter - spaces out requests to each host (default a new
                   createRateLimiter(); tests pass a fake that never waits)
     now         - clock in milliseconds for the time limit (default
                   performance.now; tests pass a fake)
     onPage      - called after each page, for progress updates:
                   { page, depth, fetched, maxPages, waiting, repeat, requested }
                   requested is false for pages that were never fetched
                   (out of scope or blocked by robots.txt)
     onProgress  - called before each page is started, for a progress
                   line ("fetched 8 of 19 pages found so far"):
                   { fetched, waiting, maxPages }
                   waiting counts every url in the queue, including the
                   one about to be started, so fetched + waiting is how
                   many pages the crawl knows of so far. Unlike onPage's
                   waiting it's never behind: the last page's links are
                   already queued. (onPage is called before they're
                   added, so its own line can be printed first.)
     onWait      - called just before waiting for a host, for progress
                   updates: { url, host, ms, crawlDelay }
OUT: { investigation, pages, links }
     investigation - Investigation with status, times and crawl stats
     pages         - every page visited, in the order visited
     links         - links between visited pages (both ends are in pages)
*************************************************************/
export async function crawl (startUrl, options = {}) {
  const {
    maxDepth = CRAWL_DEFAULTS.maxDepth,
    maxPages = CRAWL_DEFAULTS.maxPages,
    timeLimitMs = CRAWL_DEFAULTS.timeLimitMs,
    getHtml = fetchHtml,
    robots = createRobotsChecker(), // a new one per crawl, so robots.txt is read fresh each time
    rateLimiter = createRateLimiter(),
    now = () => performance.now(),
    onPage = () => {},
    onProgress = () => {},
    onWait = () => {}
  } = options
  checkLimits(maxDepth, maxPages, timeLimitMs)

  const investigation = createInvestigation({ startUrl, maxDepth, maxPages, timeLimitMs })
  const startedAt = now()

  // Each queue item knows its own depth. Breadth-first = take from the front, add to the back.
  const queue = []

  // Urls are marked as queued when they're ADDED, not when they're fetched,
  // so a page linked from five places only goes in the queue once
  const queued = new Set()

  const pagesByKey = new Map() // normalized final url -> Page
  const aliases = new Map() //    normalized requested url -> normalized final url (redirects)
  const foundLinks = []
  let fetched = 0
  let waitedMs = 0
  let outOfTime = false

  // A page that's kept without being fetched (out of scope, blocked by robots.txt)
  const recordUnfetched = page => {
    pagesByKey.set(keyOf(page.url), page)
    onPage({ page, depth: page.depth, fetched, maxPages, waiting: queue.length, repeat: false, requested: false })
  }

  // Every newly found url goes through here: out-of-scope ones are recorded
  // straight away without a request, the rest wait in the queue to be fetched
  const addUrl = (url, depth) => {
    queued.add(keyOf(url))

    const scope = shouldFollow(url)
    if (scope.follow) {
      queue.push({ url, depth })
      return
    }
    recordUnfetched(unusedPage(FETCH_STATUS.OUT_OF_SCOPE, { url, depth }, `Out of scope: ${scope.reason}, not fetched`))
  }

  addUrl(startUrl, 0)

  while (queue.length > 0 && fetched < maxPages) {
    // At the top of the loop, every way through the last page (fetched, blocked,
    // skipped as a repeat) has finished, its links included
    onProgress({ fetched, waiting: queue.length, maxPages })

    // Checked before taking the next url, so it stays in the queue and is counted as unfollowed
    if (now() - startedAt >= timeLimitMs) {
      outOfTime = true
      break
    }

    const { url, depth } = queue.shift()

    // A redirect may already have reached this page: if R was fetched before C and
    // R redirected to C, C is already stored, so don't fetch it again or use up the cap
    if (pagesByKey.has(keyOf(url))) continue

    // robots.txt is checked, not when the link was found like scope is:
    // it can take a request, and pages the cap never reaches shouldn't cost one
    const permission = await robots.check(url)
    if (!permission.allowed) {
      recordUnfetched(unusedPage(FETCH_STATUS.BLOCKED_BY_ROBOTS, { url, depth }, `${permission.reason}, not fetched`))
      continue
    }

    // Wait our turn for this host, then fetch
    waitedMs += await rateLimiter.wait(url, { crawlDelay: permission.crawlDelay, onWait })
    const result = await processPage(url, { getHtml, depth })
    fetched++

    // The request reached the site that was asked for and, after a redirect, the
    // one it ended on: both wait before their next request. A page from the dev
    // cache was never requested, so it doesn't make anyone wait.
    if (!result.fromCache) {
      rateLimiter.record(url)
      rateLimiter.record(result.page.url)
    }

    const { page, links } = await checkFinalUrl(result, url, robots)

    // After a redirect the page's real address may differ from the url that was queued
    const pageKey = keyOf(page.url)
    aliases.set(keyOf(url), pageKey)
    queued.add(pageKey) // links to the final address shouldn't be queued again

    // The other order: C was fetched first, and R turns out to redirect to it.
    // That can only be known after fetching R, so keep the first copy only
    const repeat = pagesByKey.has(pageKey)
    if (!repeat) pagesByKey.set(pageKey, page)

    onPage({ page, depth, fetched, maxPages, waiting: queue.length, repeat, requested: true })

    // Deepest level: keep the page, don't follow its links
    if (repeat || depth >= maxDepth) continue

    for (const link of links) {
      foundLinks.push(link)
      if (!queued.has(keyOf(link.target))) addUrl(link.target, depth + 1)
    }
  }

  // The start page timing out or being a pdf fails the investigation just like a 404 does
  const startPage = pagesByKey.values().next().value
  const startFailed = !wasFetched(startPage)

  // Anything still queued was found but never visited because of the page cap or
  // the time limit, except pages a redirect already reached (they'd have been skipped anyway)
  const unvisited = queue.filter(item => !pagesByKey.has(keyOf(item.url)))
  let stopReason = STOP_REASON.COMPLETE
  if (unvisited.length > 0) stopReason = outOfTime ? STOP_REASON.TIME_LIMIT : STOP_REASON.PAGE_CAP

  return {
    investigation: finishInvestigation(investigation, {
      status: startFailed ? INVESTIGATION_STATUS.FAILED : INVESTIGATION_STATUS.DONE,
      pagesFetched: fetched,
      unfollowed: unvisited.length,
      waitedMs: Math.round(waitedMs),
      stopReason
    }),
    pages: [...pagesByKey.values()],
    links: connectLinks(foundLinks, aliases, pagesByKey)
  }
}

/*************************************************************
connectLinks(foundLinks, aliases, pagesByKey)
Turns the links found during the crawl into the graph's edges:
  - each target is pointed at the page it really reached (after redirects)
  - links to pages that were never visited (page cap) are dropped,
    they're counted in investigation.unfollowed instead
  - a page linking to itself (after redirects) is dropped
  - the same source -> target pair is kept once (the first one found)
*************************************************************/
function connectLinks (foundLinks, aliases, pagesByKey) {
  const links = []
  const pairs = new Set()

  for (const link of foundLinks) {
    const sourceKey = keyOf(link.source)
    const requestedKey = keyOf(link.target)
    const targetKey = aliases.get(requestedKey) ?? requestedKey

    const target = pagesByKey.get(targetKey)
    if (!target || targetKey === sourceKey) continue

    const pair = `${sourceKey} -> ${targetKey}`
    if (pairs.has(pair)) continue
    pairs.add(pair)

    links.push({ ...link, target: target.url })
  }

  return links
}

/*************************************************************
checkFinalUrl(result, requestedUrl, robots)
A url can pass scope and robots.txt, then redirect somewhere that
doesn't: a short link to x.com, or onto a page robots.txt disallows.
fetch follows redirects by itself, so that's only known after
fetching. The page is kept with the status it should have had, but
nothing from it is used: no title or date, and no links to follow.

OUT: { page, links } - the processPage result, or the replaced page with no links
*************************************************************/
async function checkFinalUrl (result, requestedUrl, robots) {
  const { page } = result
  const replaceWith = (fetchStatus, error) => ({ page: unusedPage(fetchStatus, page, error), links: [] })

  const scope = shouldFollow(page.url)
  if (!scope.follow) return replaceWith(FETCH_STATUS.OUT_OF_SCOPE, `Out of scope: ${scope.reason}, reached through a redirect`)

  // robots.txt only needs asking again when the address changed, and only if
  // the page is going to be used: a failed page has nothing in it to use
  const redirected = keyOf(page.url) !== keyOf(requestedUrl)
  if (!redirected || !wasFetched(page)) return result

  const permission = await robots.check(page.url)
  if (!permission.allowed) return replaceWith(FETCH_STATUS.BLOCKED_BY_ROBOTS, `${permission.reason}, reached through a redirect`)

  return result
}

// A page that's in the graph but whose content isn't used: never fetched, or fetched and
// then found to be out of scope or blocked. Its statusCode is kept if there was a
// response; its metadata never is.
function unusedPage (fetchStatus, { url, requestedUrl = url, depth, statusCode = null }, error) {
  return createPage({ url, requestedUrl, depth, statusCode, error, fetchStatus })
}

// Normalized form of a url for comparing pages. Invalid urls compare as themselves.
function keyOf (url) {
  return normalizeUrl(url) ?? url
}

function checkLimits (maxDepth, maxPages, timeLimitMs) {
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw new RangeError(`maxDepth must be a whole number 0 or more, got ${maxDepth}`)
  }
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new RangeError(`maxPages must be a whole number 1 or more, got ${maxPages}`)
  }
  if (typeof timeLimitMs !== 'number' || !(timeLimitMs > 0)) {
    throw new RangeError(`timeLimitMs must be a number above 0, got ${timeLimitMs}`)
  }
}
