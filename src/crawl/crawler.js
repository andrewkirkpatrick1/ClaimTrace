import { processPage } from '../pipeline/processPage.js'
import { fetchHtml } from '../fetch/httpClient.js'
import { normalizeUrl } from '../url/normalizeUrl.js'
import { shouldFollow } from './scope.js'
import { createPage, wasFetched, FETCH_STATUS } from '../models/page.js'
import {
  createInvestigation,
  finishInvestigation,
  INVESTIGATION_STATUS,
  STOP_REASON
} from '../models/investigation.js'

export const CRAWL_DEFAULTS = Object.freeze({ maxDepth: 2, maxPages: 25 })

/*************************************************************
crawl(startUrl, { maxDepth, maxPages, getHtml, onPage })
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

IN:  startUrl
     maxDepth - links away from the start to go (default 2)
     maxPages - most pages to fetch (default 25)
     getHtml  - how to get html: fetchHtml (default) or getCachedHtml
     onPage   - called after each page, for progress updates:
                { page, depth, fetched, maxPages, waiting, repeat, requested }
                requested is false for out-of-scope pages that were never fetched
OUT: { investigation, pages, links }
     investigation - Investigation with status, times and crawl stats
     pages         - every page visited, in the order visited
     links         - links between visited pages (both ends are in pages)
*************************************************************/
export async function crawl (startUrl, options = {}) {
  const {
    maxDepth = CRAWL_DEFAULTS.maxDepth,
    maxPages = CRAWL_DEFAULTS.maxPages,
    getHtml = fetchHtml,
    onPage = () => {}
  } = options
  checkLimits(maxDepth, maxPages)

  const investigation = createInvestigation({ startUrl, maxDepth, maxPages })

  // Each queue item knows its own depth. Breadth-first = take from the front, add to the back.
  const queue = []

  // Urls are marked as queued when they're ADDED, not when they're fetched,
  // so a page linked from five places only goes in the queue once
  const queued = new Set()

  const pagesByKey = new Map() // normalized final url -> Page
  const aliases = new Map() //    normalized requested url -> normalized final url (redirects)
  const foundLinks = []
  let fetched = 0

  // Every newly found url goes through here: out-of-scope ones are recorded
  // straight away without a request, the rest wait in the queue to be fetched
  const addUrl = (url, depth) => {
    queued.add(keyOf(url))

    const scope = shouldFollow(url)
    if (scope.follow) {
      queue.push({ url, depth })
      return
    }

    const page = outOfScopePage({ url, depth, error: `Out of scope: ${scope.reason}, not fetched` })
    pagesByKey.set(keyOf(url), page)
    onPage({ page, depth, fetched, maxPages, waiting: queue.length, repeat: false, requested: false })
  }

  addUrl(startUrl, 0)

  while (queue.length > 0 && fetched < maxPages) {
    const { url, depth } = queue.shift()

    // A redirect may already have reached this page: if R was fetched before C and
    // R redirected to C, C is already stored, so don't fetch it again or use up the cap
    if (pagesByKey.has(keyOf(url))) continue

    const result = await processPage(url, { getHtml, depth })
    fetched++

    // A url can look fine and only land on x.com (or a pdf) after a redirect.
    // That's only known now, after fetching: keep the page, but use nothing from it
    const scope = shouldFollow(result.page.url)
    const page = scope.follow
      ? result.page
      : outOfScopePage({ ...result.page, error: `Out of scope: ${scope.reason}, reached through a redirect` })
    const links = scope.follow ? result.links : []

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

  // Anything still queued was found but never visited because of the page cap,
  // except pages a redirect already reached (they'd have been skipped anyway)
  const unvisited = queue.filter(item => !pagesByKey.has(keyOf(item.url)))

  return {
    investigation: finishInvestigation(investigation, {
      status: startFailed ? INVESTIGATION_STATUS.FAILED : INVESTIGATION_STATUS.DONE,
      pagesFetched: fetched,
      unfollowed: unvisited.length,
      stopReason: unvisited.length > 0 ? STOP_REASON.PAGE_CAP : STOP_REASON.COMPLETE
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

// A page that's in the graph but wasn't fetched, or was fetched and then found to be
// out of scope. Its statusCode is kept if there was a response; its metadata never is.
function outOfScopePage ({ url, requestedUrl = url, depth, statusCode = null, error }) {
  return createPage({ url, requestedUrl, depth, statusCode, error, fetchStatus: FETCH_STATUS.OUT_OF_SCOPE })
}

// Normalized form of a url for comparing pages. Invalid urls compare as themselves.
function keyOf (url) {
  return normalizeUrl(url) ?? url
}

function checkLimits (maxDepth, maxPages) {
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw new RangeError(`maxDepth must be a whole number 0 or more, got ${maxDepth}`)
  }
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new RangeError(`maxPages must be a whole number 1 or more, got ${maxPages}`)
  }
}
