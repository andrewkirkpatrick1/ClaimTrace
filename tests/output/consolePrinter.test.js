import { test } from 'node:test'
import assert from 'node:assert/strict'
import { printArticle, printError, printResult, printTotals, printCrawl, printCrawlProgress, printCrawlWait, printInvestigationList } from '../../src/output/consolePrinter.js'
import { createInvestigation, finishInvestigation, STOP_REASON } from '../../src/models/investigation.js'
import { createPage, FETCH_STATUS } from '../../src/models/page.js'
import { createLink } from '../../src/models/link.js'

// Runs fn with console.log captured, returns everything it printed as one string
function captureOutput (t, fn) {
  const log = t.mock.method(console, 'log', () => {})
  fn()
  return log.mock.calls.map(call => call.arguments.join(' ')).join('\n')
}

const summary = { found: 3, kept: 2, skipped: 1, skippedBy: { duplicate: 1 } }
const body = { text: 'x'.repeat(1234), element: {}, method: 'schema' }
const PAGE_URL = 'https://www.example.com/news/bridge-vote'

const page = createPage({
  url: PAGE_URL,
  fetchStatus: FETCH_STATUS.OK,
  statusCode: 200,
  metadata: {
    title: 'City council approves new bridge',
    siteName: 'Example News',
    author: 'Jane Doe',
    date: '2026-09-25T14:00:00.000Z',
    dateSource: 'schema:datePublished'
  }
})

const links = [
  createLink(PAGE_URL, 'https://www.citygov.example/minutes', 'meeting minutes', 'The vote passed, according to meeting minutes.', false),
  createLink(PAGE_URL, 'https://www.example.com/news/report', 'report', 'A report found the bridge unsafe.', true)
]

// A processPage result for an article
const result = { page, links, body, summary }

test('printArticle shows the header, metadata and summary', t => {
  const output = captureOutput(t, () => printArticle(result))

  assert.match(output, /^=+\nhttps:\/\/www\.example\.com\/news\/bridge-vote\n=+/)
  assert.match(output, /Title: +City council approves new bridge/)
  assert.match(output, /Site: +Example News/)
  assert.match(output, /Author: +Jane Doe/)
  assert.match(output, /Published: 2026-09-25T14:00:00\.000Z  \(from schema:datePublished\)/)
  assert.match(output, /Body: +found by schema, 1,234 characters/)
  assert.match(output, /Links: +Kept 2 of 3 links \(skipped 1: 1 duplicate\)/)
})

test('printArticle numbers each link with its type, url and quoted sentence', t => {
  const output = captureOutput(t, () => printArticle(result))

  assert.match(output, / {2}1\. meeting minutes {2}\[external\]\n {5}https:\/\/www\.citygov\.example\/minutes\n {5}"The vote passed, according to meeting minutes\."/)
  assert.match(output, / {2}2\. report {2}\[same site\]/)
})

test('missing metadata prints as "unknown"', t => {
  const bare = { ...result, page: createPage({ url: PAGE_URL, fetchStatus: FETCH_STATUS.OK }) }
  const output = captureOutput(t, () => printArticle(bare))

  assert.match(output, /Title: +unknown/)
  assert.match(output, /Site: +unknown/)
  assert.match(output, /Author: +unknown/)
  assert.match(output, /Published: unknown/)
})

test('warns when the body was guessed or its container wasn\'t found', t => {
  const output = captureOutput(t, () => printArticle({ ...result, body: { ...body, method: 'paragraphs', element: null } }))

  assert.match(output, /Warning: page has no schema text/)
  assert.match(output, /Warning: could not find the body element/)
})

test('says so when there are no source links', t => {
  const output = captureOutput(t, () => printArticle({ ...result, links: [], summary: { ...summary, kept: 0 } }))
  assert.match(output, /No source links found in the article body\./)
})

test('long context sentences wrap at 100 characters', t => {
  const long = { ...links[0], contextSentence: 'word '.repeat(60).trim() }
  const output = captureOutput(t, () => printArticle({ ...result, links: [long] }))

  const sentenceLines = output.split('\n').filter(line => line.includes('word'))
  assert.ok(sentenceLines.length > 1, 'should wrap onto several lines')
  for (const line of sentenceLines) assert.ok(line.length <= 100, `line too long: ${line.length}`)
})

test('printError shows the url and why it was skipped', t => {
  const output = captureOutput(t, () => printError('https://www.example.com/a', 'Response failed: 403 Forbidden'))

  assert.match(output, /https:\/\/www\.example\.com\/a/)
  assert.match(output, /Skipped: Response failed: 403 Forbidden/)
})

test('printResult prints the article report, or why the page was skipped', t => {
  const failed = { page: createPage({ url: 'https://a.example/x', requestedUrl: 'https://a.example/old', fetchStatus: FETCH_STATUS.FAILED, error: 'Response failed: 404 Not Found' }), links: [] }
  const noArticle = { page: createPage({ url: 'https://a.example/home', fetchStatus: FETCH_STATUS.NO_ARTICLE }), links: [] }
  const timedOut = { page: createPage({ url: 'https://a.example/slow', fetchStatus: FETCH_STATUS.TIMED_OUT, error: 'Timed out after 10 s' }), links: [] }
  const notHtml = { page: createPage({ url: 'https://a.example/x.pdf', fetchStatus: FETCH_STATUS.NOT_HTML, statusCode: 200, error: 'Not a web page: application/pdf' }), links: [] }

  assert.match(captureOutput(t, () => printResult(result)), /Title: +City council approves new bridge/)
  assert.match(captureOutput(t, () => printResult(failed)), /https:\/\/a\.example\/old\n=+\nSkipped: Response failed: 404 Not Found/)
  assert.match(captureOutput(t, () => printResult(noArticle)), /https:\/\/a\.example\/home\n=+\nSkipped: no article body found/)
  assert.match(captureOutput(t, () => printResult(timedOut)), /Skipped: Timed out after 10 s/)
  assert.match(captureOutput(t, () => printResult(notHtml)), /Skipped: Not a web page: application\/pdf/)
})

test('printTotals counts articles processed and links found, ignoring failures', t => {
  const failed = { page: createPage({ url: 'https://a.example/x', fetchStatus: FETCH_STATUS.FAILED }), links: [] }
  const output = captureOutput(t, () => printTotals([result, failed, { ...result, links: [links[0]] }]))
  assert.match(output, /Done: 2 of 3 articles processed, 3 source links found/)
})

// A small finished crawl: start -> report (ok), start -> gone (failed), plus a pdf (notHtml)
function sampleCrawl ({ stopReason = STOP_REASON.COMPLETE, unfollowed = 0, waitedMs = 1250 } = {}) {
  const startUrl = 'https://www.example.com/start'
  const pages = [
    createPage({ url: startUrl, depth: 0, fetchStatus: FETCH_STATUS.OK, metadata: { title: 'Start story', siteName: 'Example News', date: '2026-09-25T14:00:00.000Z', dateSource: 'schema:datePublished' } }),
    createPage({ url: 'https://gov.example/report', depth: 1, fetchStatus: FETCH_STATUS.OK, metadata: { title: 'The report' } }),
    createPage({ url: 'https://gone.example/x', depth: 1, fetchStatus: FETCH_STATUS.FAILED, error: 'Response failed: 404 Not Found' }),
    createPage({ url: 'https://gov.example/data.pdf', depth: 1, fetchStatus: FETCH_STATUS.NOT_HTML, statusCode: 200, error: 'Not a web page: application/pdf' })
  ]
  const crawlLinks = [
    createLink(startUrl, 'https://gov.example/report', 'the report', 'A report said so.', false),
    createLink(startUrl, 'https://gone.example/x', 'old page', 'An old page said so too.', false)
  ]
  const started = createInvestigation({ startUrl, maxDepth: 1, maxPages: 25, timeLimitMs: 90_000, now: new Date('2026-11-11T12:00:00Z') })
  const investigation = finishInvestigation(started, { pagesFetched: 4, unfollowed, waitedMs, stopReason, now: new Date('2026-11-11T12:00:02.5Z') })
  return { investigation, pages, links: crawlLinks }
}

test('printCrawl shows the run summary', t => {
  const output = captureOutput(t, () => printCrawl(sampleCrawl()))

  assert.match(output, /Crawl: https:\/\/www\.example\.com\/start/)
  assert.match(output, /Status: +done, 4 pages in 2\.5s \(4 fetched, 1\.3s waiting between requests, depth 1, cap 25\)/)
  assert.match(output, /Stopped: +every page within depth 1 was visited/)
  assert.match(output, /Links: +2 between these pages/)
})

test('printCrawl reports a page cap stop', t => {
  const output = captureOutput(t, () => printCrawl(sampleCrawl({ stopReason: STOP_REASON.PAGE_CAP, unfollowed: 7 })))
  assert.match(output, /Stopped: +page cap reached, 7 pages found but not visited/)
})

test('printCrawl reports a time limit stop', t => {
  const output = captureOutput(t, () => printCrawl(sampleCrawl({ stopReason: STOP_REASON.TIME_LIMIT, unfollowed: 6 })))
  assert.match(output, /Stopped: +time limit reached \(90 s\), 6 pages found but not visited/)
})

test('printCrawl says why a failed crawl stopped, instead of "every page was visited"', t => {
  const startUrl = 'https://x.com/someone/status/1'
  const started = createInvestigation({ startUrl, maxDepth: 2, maxPages: 25, timeLimitMs: 90_000, now: new Date('2026-11-11T12:00:00Z') })
  const investigation = finishInvestigation(started, { status: 'failed', pagesFetched: 0, now: new Date('2026-11-11T12:00:00.1Z') })
  const pages = [createPage({ url: startUrl, fetchStatus: FETCH_STATUS.OUT_OF_SCOPE, error: 'Out of scope: social media (x.com), not fetched' })]

  const output = captureOutput(t, () => printCrawl({ investigation, pages, links: [] }))
  assert.match(output, /Stopped: +the start page couldn't be fetched \(Out of scope: social media \(x\.com\), not fetched\)/)
  assert.doesNotMatch(output, /every page within depth/)
})

// What a crawl that never finished looks like once it's marked: failed, with no pages or links
function unfinishedCrawl (stopReason, finishedAt) {
  const started = createInvestigation({ startUrl: 'https://www.example.com/start', maxDepth: 2, maxPages: 25, timeLimitMs: 90_000, now: new Date('2026-11-17T09:00:00Z') })
  const investigation = finishInvestigation(started, { status: 'failed', pagesFetched: 0, stopReason, now: new Date(finishedAt) })
  return { investigation, pages: [], links: [] }
}

test('printCrawl says when the server stopped before the crawl finished, without a made-up duration', t => {
  // Marked interrupted two days later, when the server started again
  const output = captureOutput(t, () => printCrawl(unfinishedCrawl(STOP_REASON.INTERRUPTED, '2026-11-19T09:00:00Z')))
  assert.match(output, /Status: +failed, 0 pages \(0 fetched, 0\.0s waiting between requests, depth 2, cap 25\)/)
  assert.match(output, /Stopped: +the server stopped before this crawl finished, so none of its pages were saved/)
  assert.doesNotMatch(output, /start page couldn't be fetched|every page within depth/)
})

test('printCrawl says when the crawl hit an unexpected error', t => {
  const output = captureOutput(t, () => printCrawl(unfinishedCrawl(STOP_REASON.ERROR, '2026-11-17T09:00:03Z')))
  assert.match(output, /Status: +failed, 0 pages in 3\.0s \(0 fetched,/)
  assert.match(output, /Stopped: +the crawl hit an unexpected error, so none of its pages were saved/)
  assert.doesNotMatch(output, /start page couldn't be fetched|every page within depth/)
})

test('printCrawl says "1 page", not "1 pages"', t => {
  const crawlResult = sampleCrawl({ stopReason: STOP_REASON.PAGE_CAP, unfollowed: 1, waitedMs: 0 })
  crawlResult.pages = crawlResult.pages.slice(0, 1)
  const output = captureOutput(t, () => printCrawl(crawlResult))

  assert.match(output, /Status: +done, 1 page in 2\.5s \(4 fetched, 0\.0s waiting between requests,/)
  assert.match(output, /Stopped: +page cap reached, 1 page found but not visited/)
})

test('printCrawl lists pages by depth with site, date and where they were linked from', t => {
  const output = captureOutput(t, () => printCrawl(sampleCrawl()))

  assert.match(output, /Depth 0\n +1\. \[ok\] Start story\n +https:\/\/www\.example\.com\/start\n +Example News \| 2026-09-25 \(schema:datePublished\)/)
  assert.match(output, /Depth 1\n +2\. \[ok\] The report\n.*\n +site unknown \| date unknown\n +from #1 "the report"/)
  assert.match(output, / +3\. \[failed\] https:\/\/gone\.example\/x\n +Response failed: 404 Not Found\n +from #1 "old page"/)
  // any page that wasn't fetched shows its error, not "site unknown | date unknown"
  assert.match(output, / +4\. \[notHtml\] https:\/\/gov\.example\/data\.pdf\n +Not a web page: application\/pdf\n/)
})

test('printCrawl counts extra incoming links', t => {
  const crawlResult = sampleCrawl()
  crawlResult.links.push(createLink('https://gov.example/report', 'https://gone.example/x', 'see', 'See it.', false))
  const output = captureOutput(t, () => printCrawl(crawlResult))
  assert.match(output, /from #1 "old page" \(\+1 more\)/)
})

test('printCrawlProgress writes one line to stderr', t => {
  const error = t.mock.method(console, 'error', () => {})
  const page = createPage({ url: 'https://c.example/a', requestedUrl: 'https://r.example/a', fetchStatus: FETCH_STATUS.OK })

  printCrawlProgress({ page, depth: 1, fetched: 3, maxPages: 25, repeat: false })
  printCrawlProgress({ page, depth: 1, fetched: 12, maxPages: 25, repeat: true })

  assert.equal(error.mock.calls[0].arguments[0], '[ 3/25] depth 1  ok              https://r.example/a')
  assert.equal(error.mock.calls[1].arguments[0], '[12/25] depth 1  repeat          https://r.example/a')
})

test('printCrawlProgress shows - instead of a fetch number for pages that weren\'t requested', t => {
  const error = t.mock.method(console, 'error', () => {})
  const page = createPage({ url: 'https://x.com/someone/status/1', fetchStatus: FETCH_STATUS.OUT_OF_SCOPE })

  printCrawlProgress({ page, depth: 1, fetched: 3, maxPages: 25, repeat: false, requested: false })

  assert.equal(error.mock.calls[0].arguments[0], '[ -/25] depth 1  outOfScope      https://x.com/someone/status/1')
})

test('printCrawlWait says why the crawl is pausing, for waits of 2 s or more', t => {
  const error = t.mock.method(console, 'error', () => {})

  printCrawlWait({ host: 'www.example.org', ms: 9800, crawlDelay: 10 })
  printCrawlWait({ host: 'www.example.org', ms: 2000, crawlDelay: null })

  assert.equal(error.mock.calls[0].arguments[0], '        waiting 9.8 s before the next request to www.example.org (its robots.txt asks for 10 s between requests)')
  assert.equal(error.mock.calls[1].arguments[0], '        waiting 2.0 s before the next request to www.example.org')
})

test('printCrawlWait stays quiet for the usual short waits', t => {
  const error = t.mock.method(console, 'error', () => {})
  printCrawlWait({ host: 'www.example.org', ms: 999, crawlDelay: null })
  printCrawlWait({ host: 'www.example.org', ms: 1999, crawlDelay: 2 })
  assert.equal(error.mock.calls.length, 0)
})

test('printCrawl counts out-of-scope pages and shows why each one was skipped', t => {
  const crawlResult = sampleCrawl()
  crawlResult.pages.push(createPage({
    url: 'https://x.com/someone/status/1',
    depth: 1,
    fetchStatus: FETCH_STATUS.OUT_OF_SCOPE,
    error: 'Out of scope: social media (x.com), not fetched'
  }))
  const output = captureOutput(t, () => printCrawl(crawlResult))

  assert.match(output, /Skipped: +1 out of scope \(social media, pdfs, paper sites\); kept as pages, not followed/)
  assert.match(output, / +5\. \[outOfScope\] https:\/\/x\.com\/someone\/status\/1\n +Out of scope: social media \(x\.com\), not fetched/)
})

test('printCrawl counts robots.txt blocks on the skipped line too', t => {
  const crawlResult = sampleCrawl()
  const blocked = url => createPage({ url, depth: 1, fetchStatus: FETCH_STATUS.BLOCKED_BY_ROBOTS, error: 'Blocked by robots.txt (Disallow: /private/), not fetched' })
  crawlResult.pages.push(blocked('https://b.example/private/1'), blocked('https://b.example/private/2'))

  const output = captureOutput(t, () => printCrawl(crawlResult))
  assert.match(output, /Skipped: +2 blocked by robots\.txt; kept as pages, not followed/)
  assert.match(output, /\[blockedByRobots\] https:\/\/b\.example\/private\/1\n +Blocked by robots\.txt \(Disallow: \/private\/\), not fetched/)

  crawlResult.pages.push(createPage({ url: 'https://x.com/a', depth: 1, fetchStatus: FETCH_STATUS.OUT_OF_SCOPE, error: 'Out of scope' }))
  const both = captureOutput(t, () => printCrawl(crawlResult))
  assert.match(both, /Skipped: +1 out of scope \(social media, pdfs, paper sites\), 2 blocked by robots\.txt; kept/)
})

test('printCrawl leaves out the skipped line when nothing was out of scope', t => {
  const output = captureOutput(t, () => printCrawl(sampleCrawl()))
  assert.doesNotMatch(output, /Skipped:/)
})


test('printInvestigationList shows a row per investigation with its start url underneath', t => {
  const output = captureOutput(t, () => printInvestigationList([
    { id: 12, startUrl: 'https://www.example.com/news/bridge-vote', title: 'City council approves new bridge', status: 'done', startedAt: '2026-11-16T18:57:25.993Z', maxDepth: 2, pageCount: 18 },
    { id: 3, startUrl: 'https://news.example/missing', title: null, status: 'failed', startedAt: '2026-11-02T09:05:00.000Z', maxDepth: 1, pageCount: 1 }
  ]))

  assert.equal(output, [
    '  ID  Started (UTC)     Status   Depth  Pages  Title',
    '  12  2026-11-16 18:57  done         2     18  City council approves new bridge',
    '                                               https://www.example.com/news/bridge-vote',
    '   3  2026-11-02 09:05  failed       1      1  (no title)',
    '                                               https://news.example/missing',
    '',
    '2 saved investigations. Show one again with: npm start -- --show <id>'
  ].join('\n'))
})

test('printInvestigationList says how to save a crawl when there are none', t => {
  const output = captureOutput(t, () => printInvestigationList([]))
  assert.equal(output, 'No saved investigations yet. Save a crawl with: npm run crawl -- --save <url>')
})
