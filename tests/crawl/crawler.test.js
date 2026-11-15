import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crawl, CRAWL_DEFAULTS } from '../../src/crawl/crawler.js'
import { createFetchResult } from '../../src/fetch/httpClient.js'
import { articleHtml } from '../helpers.js'

/*************************************************************
A fake "web" of pages, so the crawler can be tested without the internet.

  A (start) -> B, C, X, R
  B         -> A (a loop back to the start), D, E
  C         -> D (D is linked from two pages), F
  X            404, can't be fetched
  R            redirects to C (so R and C are the same page)
  D         -> G (D is at depth 2, so G is never visited)
  E            not an article (no body, no links)
  F            article with no links
  G            only reachable from depth 2
*************************************************************/
const URL = {
  A: 'https://a.example/start',
  B: 'https://b.example/story',
  C: 'https://c.example/report',
  X: 'https://x.example/gone',
  R: 'https://r.example/old-address',
  D: 'https://d.example/data',
  E: 'https://e.example/',
  F: 'https://f.example/notes',
  G: 'https://g.example/deep',
  S: 'https://s.example/slow' // not linked from anywhere, only used as a start page
}

const WEB = {
  [URL.A]: { html: articleHtml('A', [URL.B, URL.C, URL.X, URL.R]) },
  [URL.B]: { html: articleHtml('B', [URL.A, URL.D, URL.E]) },
  [URL.C]: { html: articleHtml('C', [URL.D, URL.F]) },
  [URL.X]: { statusCode: 404, error: 'Response failed: 404 Not Found' },
  [URL.R]: { html: articleHtml('C', [URL.D, URL.F]), finalUrl: URL.C },
  [URL.D]: { html: articleHtml('D', [URL.G]) },
  [URL.E]: { html: '<html><head><title>E home</title></head><body><p>Welcome</p></body></html>' },
  [URL.F]: { html: articleHtml('F') },
  [URL.G]: { html: articleHtml('G') },
  [URL.S]: { statusCode: null, error: 'Timed out after 10 s', failure: 'timedOut' }
}

// A getHtml that serves WEB and records every url it was asked for
function fakeGetHtml () {
  const requests = []
  const getHtml = async url => {
    requests.push(url)
    const result = createFetchResult(url)
    const page = WEB[url]
    if (!page) {
      result.error = 'Fetch failed: getaddrinfo ENOTFOUND'
      return result
    }
    result.finalUrl = page.finalUrl ?? url
    result.statusCode = page.statusCode ?? 200
    result.error = page.error ?? null
    result.failure = page.failure ?? null
    result.html = page.html ?? null
    return result
  }
  return { getHtml, requests }
}

// "A -> B" for each link, to compare edges easily
const edgesOf = links => links.map(link => `${nameOf(link.source)} -> ${nameOf(link.target)}`)
const nameOf = url => Object.keys(URL).find(name => URL[name] === url)

test('depth 2: visits every reachable page breadth-first, each at its depth', async () => {
  const { getHtml } = fakeGetHtml()
  const { pages } = await crawl(URL.A, { maxDepth: 2, getHtml })

  assert.deepEqual(pages.map(page => [nameOf(page.url), page.depth]), [
    ['A', 0],
    ['B', 1], ['C', 1], ['X', 1], // R redirected to C, so it isn't a separate page
    ['D', 2], ['E', 2], ['F', 2] // G is only linked from depth 2, so it's never visited
  ])
})

test('keeps failed and non-article pages, with their status', async () => {
  const { getHtml } = fakeGetHtml()
  const { pages } = await crawl(URL.A, { getHtml })
  const statusOf = name => pages.find(page => page.url === URL[name]).fetchStatus

  assert.equal(statusOf('X'), 'failed')
  assert.equal(statusOf('E'), 'noArticle')
  assert.equal(statusOf('A'), 'ok')
})

test('fetches every url at most once, despite loops and repeated links', async () => {
  const { getHtml, requests } = fakeGetHtml()
  await crawl(URL.A, { getHtml })

  assert.deepEqual(requests, [URL.A, URL.B, URL.C, URL.X, URL.R, URL.D, URL.E, URL.F])
  assert.equal(new Set(requests).size, requests.length, 'no url requested twice')
})

test('links only connect visited pages, follow redirects and are not repeated', async () => {
  const { getHtml } = fakeGetHtml()
  const { links } = await crawl(URL.A, { getHtml })

  assert.deepEqual(edgesOf(links), [
    'A -> B', 'A -> C', 'A -> X', // A -> R became A -> C, which is already there
    'B -> A', 'B -> D', 'B -> E',
    'C -> D', 'C -> F'
    // nothing from D, E or F: depth 2 is the deepest level, so their links aren't recorded
  ])
})

test('links keep their text and context sentence', async () => {
  const { getHtml } = fakeGetHtml()
  const { links } = await crawl(URL.A, { getHtml })
  const aToB = links[0]

  assert.equal(aToB.linkText, 'see source 1')
  assert.match(aToB.contextSentence, /^The A story leans on source number 1/)
  assert.equal(aToB.isInternal, false)
})

test('depth 1: visits the start page and the pages it links to', async () => {
  const { getHtml } = fakeGetHtml()
  const { pages, links } = await crawl(URL.A, { maxDepth: 1, getHtml })

  assert.deepEqual(pages.map(page => nameOf(page.url)), ['A', 'B', 'C', 'X'])
  assert.deepEqual(edgesOf(links), ['A -> B', 'A -> C', 'A -> X'])
})

test('depth 0: only the start page, with no links', async () => {
  const { getHtml, requests } = fakeGetHtml()
  const { pages, links, investigation } = await crawl(URL.A, { maxDepth: 0, getHtml })

  assert.deepEqual(pages.map(page => nameOf(page.url)), ['A'])
  assert.deepEqual(links, [])
  assert.equal(requests.length, 1)
  assert.equal(investigation.stopReason, 'complete')
})

test('a finished crawl records its results on the investigation', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation } = await crawl(URL.A, { getHtml })

  assert.equal(investigation.startUrl, URL.A)
  assert.equal(investigation.status, 'done')
  assert.equal(investigation.stopReason, 'complete')
  assert.equal(investigation.pagesFetched, 8) // 7 pages plus the redirect to C
  assert.equal(investigation.unfollowed, 0)
  assert.ok(investigation.finishedAt >= investigation.startedAt)
})

test('the page cap stops the crawl and counts what was left unvisited', async () => {
  const { getHtml, requests } = fakeGetHtml()
  const { investigation, pages, links } = await crawl(URL.A, { maxPages: 3, getHtml })

  assert.equal(requests.length, 3)
  assert.deepEqual(pages.map(page => nameOf(page.url)), ['A', 'B', 'C'])
  assert.equal(investigation.stopReason, 'pageCap')
  assert.equal(investigation.unfollowed, 5) // X, R, D, E and F were queued but never fetched
  assert.deepEqual(edgesOf(links), ['A -> B', 'A -> C', 'B -> A']) // only between visited pages
})

test('failed fetches count toward the page cap', async () => {
  const { getHtml, requests } = fakeGetHtml()
  await crawl(URL.A, { maxPages: 4, getHtml })
  assert.deepEqual(requests.slice(-1), [URL.X])
})

test('a start page that can\'t be fetched fails the investigation', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation, pages, links } = await crawl(URL.X, { getHtml })

  assert.equal(investigation.status, 'failed')
  assert.equal(pages.length, 1)
  assert.equal(pages[0].fetchStatus, 'failed')
  assert.deepEqual(links, [])
})

test('a start page that times out fails the investigation too', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation, pages } = await crawl(URL.S, { getHtml })

  assert.equal(investigation.status, 'failed')
  assert.equal(pages[0].fetchStatus, 'timedOut')
})

test('an invalid start url fails the investigation instead of throwing', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation, pages } = await crawl('not a url', { getHtml })

  assert.equal(investigation.status, 'failed')
  assert.equal(pages[0].url, 'not a url')
})

test('onPage is called after every fetch with progress counts', async () => {
  const { getHtml } = fakeGetHtml()
  const updates = []
  await crawl(URL.A, { maxPages: 5, getHtml, onPage: update => updates.push(update) })

  assert.equal(updates.length, 5)
  assert.deepEqual(updates.map(update => update.fetched), [1, 2, 3, 4, 5])
  assert.deepEqual(updates.map(update => update.depth), [0, 1, 1, 1, 1])
  assert.equal(updates[0].maxPages, 5)
  assert.equal(updates[0].waiting, 0) // A's links are queued after onPage is called
  assert.deepEqual(updates.map(update => update.repeat), [false, false, false, false, true]) // R is C again
})

test('uses depth 2 and a 25-page cap by default', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation } = await crawl(URL.A, { getHtml })

  assert.deepEqual(CRAWL_DEFAULTS, { maxDepth: 2, maxPages: 25 })
  assert.equal(investigation.maxDepth, 2)
  assert.equal(investigation.maxPages, 25)
})

test('rejects limits that aren\'t whole numbers in range', async () => {
  for (const options of [{ maxDepth: -1 }, { maxDepth: 1.5 }, { maxDepth: '2' }, { maxPages: 0 }, { maxPages: Infinity }]) {
    await assert.rejects(crawl(URL.A, options), RangeError, JSON.stringify(options))
  }
})

test('a link through a redirect points at the page it really reached', async () => {
  const start = 'https://s.example/start'
  const shortLink = 'https://short.example/abc'
  const real = 'https://t.example/real-story'
  const web = {
    [start]: { html: articleHtml('S', [shortLink]) },
    [shortLink]: { html: articleHtml('T'), finalUrl: real }
  }
  const getHtml = async url => {
    const result = createFetchResult(url)
    result.finalUrl = web[url].finalUrl ?? url
    result.statusCode = 200
    result.html = web[url].html
    return result
  }

  const { pages, links } = await crawl(start, { maxDepth: 1, getHtml })

  assert.deepEqual(pages.map(page => [page.url, page.requestedUrl]), [[start, start], [real, shortLink]])
  assert.equal(links.length, 1)
  assert.equal(links[0].target, real) // not the short link
})

/*************************************************************
Redirect reached first: A links to R first, then C, and R redirects to C.
By the time C's own turn comes, C has already been fetched (as R).
*************************************************************/
function redirectFirstWeb () {
  const urls = {
    start: 'https://a.example/start',
    redirect: 'https://r.example/old-address',
    real: 'https://c.example/report'
  }
  const web = {
    [urls.start]: { html: articleHtml('A', [urls.redirect, urls.real]) },
    [urls.redirect]: { html: articleHtml('C'), finalUrl: urls.real },
    [urls.real]: { html: articleHtml('C') }
  }
  const requests = []
  const getHtml = async url => {
    requests.push(url)
    const result = createFetchResult(url)
    result.finalUrl = web[url].finalUrl ?? url
    result.statusCode = 200
    result.html = web[url].html
    return result
  }
  return { urls, getHtml, requests }
}

test('a page already reached through a redirect is not fetched again', async () => {
  const { urls, getHtml, requests } = redirectFirstWeb()
  const updates = []

  // Plenty of room under the cap, so without the check C would be fetched a second time
  const { investigation, pages, links } = await crawl(urls.start, { maxDepth: 1, getHtml, onPage: update => updates.push(update) })

  assert.deepEqual(requests, [urls.start, urls.redirect], 'C is never requested directly')
  assert.deepEqual(pages.map(page => page.url), [urls.start, urls.real])
  assert.equal(investigation.pagesFetched, 2)
  assert.equal(updates.length, 2, 'no progress update for the skipped url')
  // Both links (to R and to C) lead to the same page, so there's one edge
  assert.deepEqual(links.map(link => [link.source, link.target]), [[urls.start, urls.real]])
})

test('pages already reached through a redirect are not counted as unvisited', async () => {
  const { urls, getHtml } = redirectFirstWeb()

  // The cap stops the crawl with C still queued, but C was already reached through R
  const { investigation, pages } = await crawl(urls.start, { maxDepth: 1, maxPages: 2, getHtml })

  assert.deepEqual(pages.map(page => page.url), [urls.start, urls.real])
  assert.equal(investigation.unfollowed, 0)
  assert.equal(investigation.stopReason, 'complete')
})
