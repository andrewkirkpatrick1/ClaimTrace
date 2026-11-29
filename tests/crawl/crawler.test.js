import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crawl, CRAWL_DEFAULTS } from '../../src/crawl/crawler.js'
import { createRobotsChecker } from '../../src/crawl/robotsChecker.js'
import { createFetchResult } from '../../src/fetch/httpClient.js'
import { articleHtml, allowAllRobots, noWaiting } from '../helpers.js'
import { createRateLimiter } from '../../src/crawl/rateLimiter.js'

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
  const { pages } = await crawl(URL.A, { maxDepth: 2, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(pages.map(page => [nameOf(page.url), page.depth]), [
    ['A', 0],
    ['B', 1], ['C', 1], ['X', 1], // R redirected to C, so it isn't a separate page
    ['D', 2], ['E', 2], ['F', 2] // G is only linked from depth 2, so it's never visited
  ])
})

test('keeps failed and non-article pages, with their status', async () => {
  const { getHtml } = fakeGetHtml()
  const { pages } = await crawl(URL.A, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })
  const statusOf = name => pages.find(page => page.url === URL[name]).fetchStatus

  assert.equal(statusOf('X'), 'failed')
  assert.equal(statusOf('E'), 'noArticle')
  assert.equal(statusOf('A'), 'ok')
})

test('fetches every url at most once, despite loops and repeated links', async () => {
  const { getHtml, requests } = fakeGetHtml()
  await crawl(URL.A, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(requests, [URL.A, URL.B, URL.C, URL.X, URL.R, URL.D, URL.E, URL.F])
  assert.equal(new Set(requests).size, requests.length, 'no url requested twice')
})

test('links only connect visited pages, follow redirects and are not repeated', async () => {
  const { getHtml } = fakeGetHtml()
  const { links } = await crawl(URL.A, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(edgesOf(links), [
    'A -> B', 'A -> C', 'A -> X', // A -> R became A -> C, which is already there
    'B -> A', 'B -> D', 'B -> E',
    'C -> D', 'C -> F'
    // nothing from D, E or F: depth 2 is the deepest level, so their links aren't recorded
  ])
})

test('links keep their text and context sentence', async () => {
  const { getHtml } = fakeGetHtml()
  const { links } = await crawl(URL.A, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })
  const aToB = links[0]

  assert.equal(aToB.linkText, 'see source 1')
  assert.match(aToB.contextSentence, /^The A story leans on source number 1/)
  assert.equal(aToB.isInternal, false)
})

test('depth 1: visits the start page and the pages it links to', async () => {
  const { getHtml } = fakeGetHtml()
  const { pages, links } = await crawl(URL.A, { maxDepth: 1, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(pages.map(page => nameOf(page.url)), ['A', 'B', 'C', 'X'])
  assert.deepEqual(edgesOf(links), ['A -> B', 'A -> C', 'A -> X'])
})

test('depth 0: only the start page, with no links', async () => {
  const { getHtml, requests } = fakeGetHtml()
  const { pages, links, investigation } = await crawl(URL.A, { maxDepth: 0, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(pages.map(page => nameOf(page.url)), ['A'])
  assert.deepEqual(links, [])
  assert.equal(requests.length, 1)
  assert.equal(investigation.stopReason, 'complete')
})

test('a finished crawl records its results on the investigation', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation } = await crawl(URL.A, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.equal(investigation.startUrl, URL.A)
  assert.equal(investigation.status, 'done')
  assert.equal(investigation.stopReason, 'complete')
  assert.equal(investigation.pagesFetched, 8) // 7 pages plus the redirect to C
  assert.equal(investigation.unfollowed, 0)
  assert.ok(investigation.finishedAt >= investigation.startedAt)
})

test('the page cap stops the crawl and counts what was left unvisited', async () => {
  const { getHtml, requests } = fakeGetHtml()
  const { investigation, pages, links } = await crawl(URL.A, { maxPages: 3, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.equal(requests.length, 3)
  assert.deepEqual(pages.map(page => nameOf(page.url)), ['A', 'B', 'C'])
  assert.equal(investigation.stopReason, 'pageCap')
  assert.equal(investigation.unfollowed, 5) // X, R, D, E and F were queued but never fetched
  assert.deepEqual(edgesOf(links), ['A -> B', 'A -> C', 'B -> A']) // only between visited pages
})

test('failed fetches count toward the page cap', async () => {
  const { getHtml, requests } = fakeGetHtml()
  await crawl(URL.A, { maxPages: 4, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })
  assert.deepEqual(requests.slice(-1), [URL.X])
})

test('a start page that can\'t be fetched fails the investigation', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation, pages, links } = await crawl(URL.X, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.equal(investigation.status, 'failed')
  assert.equal(pages.length, 1)
  assert.equal(pages[0].fetchStatus, 'failed')
  assert.deepEqual(links, [])
})

test('a start page that times out fails the investigation too', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation, pages } = await crawl(URL.S, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.equal(investigation.status, 'failed')
  assert.equal(pages[0].fetchStatus, 'timedOut')
})

test('an invalid start url fails the investigation instead of throwing', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation, pages } = await crawl('not a url', { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.equal(investigation.status, 'failed')
  assert.equal(pages[0].url, 'not a url')
})

test('onPage is called after every fetch with progress counts', async () => {
  const { getHtml } = fakeGetHtml()
  const updates = []
  await crawl(URL.A, { maxPages: 5, getHtml, robots: allowAllRobots, rateLimiter: noWaiting, onPage: update => updates.push(update) })

  assert.equal(updates.length, 5)
  assert.deepEqual(updates.map(update => update.fetched), [1, 2, 3, 4, 5])
  assert.deepEqual(updates.map(update => update.depth), [0, 1, 1, 1, 1])
  assert.equal(updates[0].maxPages, 5)
  assert.equal(updates[0].waiting, 0) // A's links are queued after onPage is called
  assert.deepEqual(updates.map(update => update.repeat), [false, false, false, false, true]) // R is C again
})

test('onProgress is called before each page, with every page found so far, the last page\'s links included', async () => {
  const { getHtml } = fakeGetHtml()
  const updates = []
  const { investigation } = await crawl(URL.A, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting, onProgress: update => updates.push(update) })

  // [fetched, waiting]: A's four links are waiting as soon as A is done, unlike
  // onPage, which is called before they're added
  assert.deepEqual(updates.map(({ fetched, waiting }) => [fetched, waiting]), [
    [0, 1], // A, about to be fetched
    [1, 4], // B, C, X, R
    [2, 5], // C, X, R, then B's D and E (A is seen already)
    [3, 5], // X, R, D, E, then C's F
    [4, 4], // X 404s with no links
    [5, 3], // R turns out to be C again, so nothing new
    [6, 2], // D is at depth 2, its links aren't followed
    [7, 1] //  F, the last one
  ])
  assert.ok(updates.every(update => update.maxPages === 25))
  // By the last call, every page the crawl will fetch has been found
  const last = updates.at(-1)
  assert.equal(last.fetched + last.waiting, investigation.pagesFetched)
})

test('onProgress stops being called once the page cap is reached', async () => {
  const { getHtml } = fakeGetHtml()
  const updates = []
  await crawl(URL.A, { maxPages: 3, getHtml, robots: allowAllRobots, rateLimiter: noWaiting, onProgress: update => updates.push(update) })

  assert.deepEqual(updates, [
    { fetched: 0, waiting: 1, maxPages: 3 },
    { fetched: 1, waiting: 4, maxPages: 3 },
    { fetched: 2, waiting: 5, maxPages: 3 }
  ])
})

test('uses depth 2, a 25-page cap and a 90 s time limit by default', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation } = await crawl(URL.A, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(CRAWL_DEFAULTS, { maxDepth: 2, maxPages: 25, timeLimitMs: 90_000 })
  assert.equal(investigation.maxDepth, 2)
  assert.equal(investigation.maxPages, 25)
  assert.equal(investigation.timeLimitMs, 90_000)
})

test('rejects limits that aren\'t whole numbers in range', async () => {
  for (const options of [{ maxDepth: -1 }, { maxDepth: 1.5 }, { maxDepth: '2' }, { maxPages: 0 }, { maxPages: Infinity }, { timeLimitMs: 0 }, { timeLimitMs: -1 }, { timeLimitMs: '90' }, { timeLimitMs: NaN }]) {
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

  const { pages, links } = await crawl(start, { maxDepth: 1, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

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
  const { investigation, pages, links } = await crawl(urls.start, { maxDepth: 1, getHtml, robots: allowAllRobots, rateLimiter: noWaiting, onPage: update => updates.push(update) })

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
  const { investigation, pages } = await crawl(urls.start, { maxDepth: 1, maxPages: 2, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(pages.map(page => page.url), [urls.start, urls.real])
  assert.equal(investigation.unfollowed, 0)
  assert.equal(investigation.stopReason, 'complete')
})

/*************************************************************
Scope: social media, pdfs and paper sites are kept as pages but
never fetched.

  A (start) -> B, TWEET, PDF, SHORT
  B         -> TWEET (already found from A)
  SHORT        a short link that redirects to x.com; its page links
               to HIDDEN, which must never be fetched
*************************************************************/
function scopeWeb () {
  const urls = {
    start: 'https://a.example/start',
    story: 'https://b.example/story',
    tweet: 'https://x.com/someone/status/1',
    pdf: 'https://gov.example/report.pdf',
    short: 'https://short.example/xyz',
    shortTarget: 'https://x.com/someone/status/2',
    hidden: 'https://c.example/hidden'
  }
  const web = {
    [urls.start]: { html: articleHtml('A', [urls.story, urls.tweet, urls.pdf, urls.short]) },
    [urls.story]: { html: articleHtml('B', [urls.tweet]) },
    [urls.short]: { html: articleHtml('X post', [urls.hidden]), finalUrl: urls.shortTarget },
    [urls.hidden]: { html: articleHtml('Hidden') }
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
  const name = url => Object.keys(urls).find(key => urls[key] === url)
  return { urls, getHtml, requests, name }
}

test('out-of-scope links become pages that are never requested', async () => {
  const { urls, getHtml, requests, name } = scopeWeb()
  const { pages, investigation } = await crawl(urls.start, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(requests, [urls.start, urls.story, urls.short])
  assert.equal(investigation.pagesFetched, 3)

  // Out-of-scope pages are recorded as soon as they're found, so they come before the queued ones
  assert.deepEqual(pages.map(page => [name(page.url), page.depth, page.fetchStatus]), [
    ['start', 0, 'ok'],
    ['tweet', 1, 'outOfScope'],
    ['pdf', 1, 'outOfScope'],
    ['story', 1, 'ok'],
    ['shortTarget', 1, 'outOfScope']
  ])

  const tweet = pages.find(page => page.url === urls.tweet)
  assert.equal(tweet.error, 'Out of scope: social media (x.com), not fetched')
  assert.equal(tweet.statusCode, null)
  assert.equal(pages.find(page => page.url === urls.pdf).error, 'Out of scope: pdf, not fetched')
})

test('links to out-of-scope pages are kept, with one page per url', async () => {
  const { urls, getHtml, name } = scopeWeb()
  const { pages, links } = await crawl(urls.start, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.equal(pages.filter(page => page.url === urls.tweet).length, 1)
  assert.deepEqual(links.map(link => `${name(link.source)} -> ${name(link.target)}`), [
    'start -> story', 'start -> tweet', 'start -> pdf', 'start -> shortTarget',
    'story -> tweet' // a second arrow to the tweet, but no second page
  ])
})

test('out-of-scope pages don\'t use up the page cap or count as unfollowed', async () => {
  const { urls, getHtml, requests, name } = scopeWeb()
  const { pages, investigation } = await crawl(urls.start, { maxPages: 2, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(requests, [urls.start, urls.story])
  assert.deepEqual(pages.map(page => name(page.url)), ['start', 'tweet', 'pdf', 'story'])
  assert.equal(investigation.pagesFetched, 2)
  assert.equal(investigation.unfollowed, 1) // only the short link; the tweet and pdf were never going to be fetched
})

test('a redirect into an out-of-scope site is marked out of scope and its links aren\'t followed', async () => {
  const { urls, getHtml, requests } = scopeWeb()
  const { pages } = await crawl(urls.start, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })
  const page = pages.find(page => page.url === urls.shortTarget)

  assert.equal(page.fetchStatus, 'outOfScope')
  assert.equal(page.requestedUrl, urls.short)
  assert.equal(page.statusCode, 200) // it was fetched, so the response is known
  assert.equal(page.title, null) //     but nothing from it is used
  assert.equal(page.error, 'Out of scope: social media (x.com), reached through a redirect')
  assert.ok(!requests.includes(urls.hidden), 'the x.com page\'s links are not followed')
})

test('an out-of-scope start page fails the investigation without any request', async () => {
  const { urls, getHtml, requests } = scopeWeb()
  const { investigation, pages, links } = await crawl(urls.tweet, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(requests, [])
  assert.equal(investigation.status, 'failed')
  assert.equal(investigation.pagesFetched, 0)
  assert.deepEqual(pages.map(page => [page.url, page.fetchStatus]), [[urls.tweet, 'outOfScope']])
  assert.deepEqual(links, [])
})

test('onPage reports out-of-scope pages without moving the fetch count', async () => {
  const { urls, getHtml, name } = scopeWeb()
  const updates = []
  await crawl(urls.start, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting, onPage: update => updates.push(update) })

  assert.deepEqual(updates.map(update => [name(update.page.url), update.fetched, update.requested]), [
    ['start', 1, true],
    ['tweet', 1, false],
    ['pdf', 1, false],
    ['story', 2, true],
    ['shortTarget', 3, true] // requested, then found to be out of scope
  ])
})

/*************************************************************
robots.txt: pages a site's robots.txt disallows are kept as pages
but never fetched.

  A (start) -> SECRET, DOWN, STORY, MOVED
  SECRET       b.example/private/..., which b.example's robots.txt disallows
  DOWN         a site whose robots.txt answers 503, so it's skipped
  STORY        allowed
  MOVED        redirects to b.example/private/..., only known after fetching;
               its page links to HIDDEN, which must never be fetched
*************************************************************/
function robotsWeb () {
  const urls = {
    start: 'https://a.example/start',
    secret: 'https://b.example/private/memo',
    down: 'https://down.example/page',
    story: 'https://b.example/story',
    moved: 'https://c.example/moved',
    movedTarget: 'https://b.example/private/other',
    hidden: 'https://d.example/hidden'
  }
  const web = {
    [urls.start]: { html: articleHtml('A', [urls.secret, urls.down, urls.story, urls.moved]) },
    [urls.story]: { html: articleHtml('Story') },
    [urls.moved]: { html: articleHtml('Moved', [urls.hidden]), finalUrl: urls.movedTarget },
    [urls.hidden]: { html: articleHtml('Hidden') }
  }
  const robotsFiles = {
    'https://b.example/robots.txt': { statusCode: 200, text: 'User-agent: *\nDisallow: /private/', error: null },
    'https://down.example/robots.txt': { statusCode: 503, text: null, error: 'Response failed: 503 Service Unavailable' }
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

  const robotsRequests = []
  const getRobotsTxt = async url => {
    robotsRequests.push(url)
    return robotsFiles[url] ?? { statusCode: 404, text: null, error: 'Response failed: 404 Not Found' }
  }
  const robots = createRobotsChecker({ getRobotsTxt })

  const name = url => Object.keys(urls).find(key => urls[key] === url)
  return { urls, getHtml, robots, requests, robotsRequests, name }
}

test('pages robots.txt disallows are kept with their reason, but never requested', async () => {
  const { urls, getHtml, robots, requests, name } = robotsWeb()
  const { pages, investigation } = await crawl(urls.start, { getHtml, robots, rateLimiter: noWaiting })

  assert.deepEqual(requests, [urls.start, urls.story, urls.moved])
  assert.equal(investigation.pagesFetched, 3)
  assert.deepEqual(pages.map(page => [name(page.url), page.depth, page.fetchStatus]), [
    ['start', 0, 'ok'],
    ['secret', 1, 'blockedByRobots'],
    ['down', 1, 'blockedByRobots'],
    ['story', 1, 'ok'],
    ['movedTarget', 1, 'blockedByRobots']
  ])

  const errorOf = key => pages.find(page => page.url === urls[key]).error
  assert.equal(errorOf('secret'), 'Blocked by robots.txt (Disallow: /private/), not fetched')
  assert.equal(errorOf('down'), 'Site skipped: robots.txt answered 503, not fetched')
})

test('each site\'s robots.txt is downloaded once, and only when one of its pages is next', async () => {
  const { urls, getHtml, robots, robotsRequests } = robotsWeb()
  await crawl(urls.start, { getHtml, robots, rateLimiter: noWaiting })

  // b.example is checked for secret, story and the redirect target, but downloaded once.
  // d.example (hidden) is never reached, so its robots.txt is never asked for.
  assert.deepEqual(robotsRequests, [
    'https://a.example/robots.txt',
    'https://b.example/robots.txt',
    'https://down.example/robots.txt',
    'https://c.example/robots.txt'
  ])
})

test('blocked pages don\'t use up the page cap', async () => {
  const { urls, getHtml, robots, requests, name } = robotsWeb()
  const { pages, investigation } = await crawl(urls.start, { maxPages: 2, getHtml, robots, rateLimiter: noWaiting })

  assert.deepEqual(requests, [urls.start, urls.story])
  assert.deepEqual(pages.map(page => name(page.url)), ['start', 'secret', 'down', 'story'])
  assert.equal(investigation.unfollowed, 1) // moved
})

test('a redirect onto a disallowed page is marked blocked and its links aren\'t followed', async () => {
  const { urls, getHtml, robots, requests } = robotsWeb()
  const { pages, links } = await crawl(urls.start, { getHtml, robots, rateLimiter: noWaiting })
  const page = pages.find(page => page.url === urls.movedTarget)

  assert.equal(page.fetchStatus, 'blockedByRobots')
  assert.equal(page.requestedUrl, urls.moved)
  assert.equal(page.statusCode, 200)
  assert.equal(page.title, null) // nothing from the page is used
  assert.equal(page.error, 'Blocked by robots.txt (Disallow: /private/), reached through a redirect')
  assert.ok(!requests.includes(urls.hidden))
  assert.ok(links.some(link => link.target === urls.movedTarget), 'the link to it is kept')
})

test('links to blocked pages are kept', async () => {
  const { urls, getHtml, robots, name } = robotsWeb()
  const { links } = await crawl(urls.start, { getHtml, robots, rateLimiter: noWaiting })

  assert.deepEqual(links.map(link => `${name(link.source)} -> ${name(link.target)}`), [
    'start -> secret', 'start -> down', 'start -> story', 'start -> movedTarget'
  ])
})

test('a start page robots.txt disallows fails the investigation without fetching it', async () => {
  const { urls, getHtml, robots, requests } = robotsWeb()
  const { investigation, pages } = await crawl(urls.secret, { getHtml, robots, rateLimiter: noWaiting })

  assert.deepEqual(requests, [])
  assert.equal(investigation.status, 'failed')
  assert.equal(investigation.pagesFetched, 0)
  assert.deepEqual(pages.map(page => page.fetchStatus), ['blockedByRobots'])
})

test('onPage reports blocked pages as not requested', async () => {
  const { urls, getHtml, robots, name } = robotsWeb()
  const updates = []
  await crawl(urls.start, { getHtml, robots, rateLimiter: noWaiting, onPage: update => updates.push(update) })

  assert.deepEqual(updates.map(update => [name(update.page.url), update.fetched, update.requested]), [
    ['start', 1, true],
    ['secret', 1, false],
    ['down', 1, false],
    ['story', 2, true],
    ['movedTarget', 3, true] // requested, then found to be disallowed
  ])
})

/*************************************************************
Rate limiting: requests to the same host are spaced out. These tests
use the real rate limiter with a fake clock, so nothing really waits:
sleeping just moves the clock forward, and the sleeps are recorded.
*************************************************************/
function rateWeb (pages, { fromCache = false } = {}) {
  const getHtml = async url => {
    const result = createFetchResult(url)
    result.finalUrl = pages[url].finalUrl ?? url
    result.statusCode = 200
    result.html = pages[url].html
    if (fromCache) result.fromCache = true
    return result
  }

  const clock = { time: 0, sleeps: [] }
  const rateLimiter = createRateLimiter({
    now: () => clock.time,
    sleep: async ms => { clock.sleeps.push(ms); clock.time += ms }
  })
  return { getHtml, rateLimiter, clock }
}

// start (a.example) -> a.example/one, b.example/one, a.example/two
const SAME_HOST = {
  'https://a.example/start': { html: articleHtml('Start', ['https://a.example/one', 'https://b.example/one', 'https://a.example/two']) },
  'https://a.example/one': { html: articleHtml('A one') },
  'https://b.example/one': { html: articleHtml('B one') },
  'https://a.example/two': { html: articleHtml('A two') }
}

test('waits a second between requests to the same host, but not between different hosts', async () => {
  const { getHtml, rateLimiter, clock } = rateWeb(SAME_HOST)
  const waits = []
  await crawl('https://a.example/start', { getHtml, robots: allowAllRobots, rateLimiter, onWait: info => waits.push(info) })

  // start: first request to a.example. a/one waits for start. b/one: first to b.example. a/two waits for a/one.
  assert.deepEqual(clock.sleeps, [1000, 1000])
  assert.deepEqual(waits.map(wait => [wait.url, wait.host, wait.ms]), [
    ['https://a.example/one', 'a.example', 1000],
    ['https://a.example/two', 'a.example', 1000]
  ])
})

test('uses the site\'s Crawl-delay when it asks for longer', async () => {
  const { getHtml, rateLimiter, clock } = rateWeb(SAME_HOST)
  const robots = { check: async () => ({ allowed: true, crawlDelay: 3 }) }
  const waits = []
  await crawl('https://a.example/start', { getHtml, robots, rateLimiter, onWait: info => waits.push(info) })

  assert.deepEqual(clock.sleeps, [3000, 3000])
  assert.deepEqual(waits.map(wait => wait.crawlDelay), [3, 3])
})

test('pages from the dev cache weren\'t requested, so they don\'t wait', async () => {
  const { getHtml, rateLimiter, clock } = rateWeb(SAME_HOST, { fromCache: true })
  await crawl('https://a.example/start', { getHtml, robots: allowAllRobots, rateLimiter })

  assert.deepEqual(clock.sleeps, [])
})

test('pages that aren\'t requested (blocked or out of scope) don\'t wait or count', async () => {
  const { getHtml } = rateWeb({
    'https://a.example/start': { html: articleHtml('Start', ['https://a.example/private/memo', 'https://x.com/someone', 'https://a.example/two']) },
    'https://a.example/two': { html: articleHtml('A two') }
  })
  const robots = {
    check: async url => url.includes('/private/')
      ? { allowed: false, reason: 'Blocked by robots.txt (Disallow: /private/)' }
      : { allowed: true, crawlDelay: null }
  }
  const waited = []
  const recorded = []
  const rateLimiter = { wait: async url => { waited.push(url); return 0 }, record: url => recorded.push(url) }
  await crawl('https://a.example/start', { getHtml, robots, rateLimiter })

  assert.deepEqual(waited, ['https://a.example/start', 'https://a.example/two'])
  assert.deepEqual([...new Set(recorded)], ['https://a.example/start', 'https://a.example/two'])
})

test('after a redirect, the host it ended on waits too', async () => {
  // start -> a.example/short (redirects to b.example/landed), b.example/other
  const { getHtml, rateLimiter, clock } = rateWeb({
    'https://a.example/start': { html: articleHtml('Start', ['https://a.example/short', 'https://b.example/other']) },
    'https://a.example/short': { html: articleHtml('Landed'), finalUrl: 'https://b.example/landed' },
    'https://b.example/other': { html: articleHtml('Other') }
  })
  await crawl('https://a.example/start', { getHtml, robots: allowAllRobots, rateLimiter })

  // short waits for start (a.example); other waits because the redirect reached b.example
  assert.deepEqual(clock.sleeps, [1000, 1000])
})

/*************************************************************
Time limit and time spent waiting
*************************************************************/

// fakeGetHtml, but every page takes `ms` on a fake clock
function slowGetHtml (ms) {
  const { getHtml, requests } = fakeGetHtml()
  const clock = { time: 0 }
  const slow = async url => {
    clock.time += ms
    return getHtml(url)
  }
  return { getHtml: slow, requests, now: () => clock.time }
}

test('stops starting new pages once the time limit has passed, and counts what was left', async () => {
  // Each page takes 40 s: A ends at 40 s, B at 80 s, C starts before 90 s and ends at 120 s
  const { getHtml, requests, now } = slowGetHtml(40_000)
  const { investigation, pages } = await crawl(URL.A, { getHtml, now, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.deepEqual(requests.map(nameOf), ['A', 'B', 'C'])
  assert.deepEqual(pages.map(page => nameOf(page.url)), ['A', 'B', 'C'])
  assert.equal(investigation.status, 'done')
  assert.equal(investigation.stopReason, 'timeLimit')
  assert.equal(investigation.unfollowed, 5) // X, R, D, E, F were found but not visited
})

test('a crawl that finishes inside the time limit is complete', async () => {
  const { getHtml, now } = slowGetHtml(1000)
  const { investigation } = await crawl(URL.A, { getHtml, now, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.equal(investigation.stopReason, 'complete')
  assert.equal(investigation.unfollowed, 0)
})

test('the page cap is reported when it stops the crawl before the time limit', async () => {
  const { getHtml, now } = slowGetHtml(1000)
  const { investigation } = await crawl(URL.A, { maxPages: 3, getHtml, now, robots: allowAllRobots, rateLimiter: noWaiting })

  assert.equal(investigation.stopReason, 'pageCap')
})

test('the time spent waiting between requests is added up', async () => {
  const { getHtml, rateLimiter } = rateWeb(SAME_HOST)
  const { investigation } = await crawl('https://a.example/start', { getHtml, robots: allowAllRobots, rateLimiter })

  assert.equal(investigation.waitedMs, 2000) // a.example/one and a.example/two each waited 1 s
})

test('no waits means waitedMs is 0', async () => {
  const { getHtml } = fakeGetHtml()
  const { investigation } = await crawl(URL.A, { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })
  assert.equal(investigation.waitedMs, 0)
})
