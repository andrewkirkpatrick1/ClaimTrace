import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toGraph, summarize } from '../../public/graph/graphModel.js'
import { progressText, formatElapsed, doneText, failureText } from '../../public/investigation/messages.js'

// The sentences the page shows while an investigation runs, once it's done, and
// when it failed

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'demo', 'fake-investigation.json')
const fake = JSON.parse(fs.readFileSync(FAKE, 'utf8'))

const running = { status: 'running' }
const progress = (pagesFetched, pagesWaiting, elapsedMs = null) => ({ queuePosition: null, pagesFetched, pagesWaiting, maxPages: 25, elapsedMs })

test('while it runs: pages fetched of every page found so far, and the time', () => {
  assert.equal(progressText(running, progress(0, 1, 1200)), 'Fetching the article… · 1 s')
  assert.equal(progressText(running, progress(1, 5, 2344)), 'Fetched 1 of 6 pages found so far · 2 s')
  assert.equal(progressText(running, progress(8, 11, 14_999)), 'Fetched 8 of 19 pages found so far · 14 s')
  assert.equal(progressText(running, progress(20, 5)), 'Fetched 20 of 25 pages found so far', 'no time when the server sent none')
  assert.equal(progressText(running, { ...progress(1, 0), maxPages: 1 }), 'Fetched 1 of 1 page found so far')
})

test('once more pages are found than the cap, the line says the cap', () => {
  assert.equal(progressText(running, progress(9, 17, 20_000)), 'Fetched 9 of 25 pages, the most it fetches (26 found so far) · 20 s')
})

test('while it waits in line: its place', () => {
  const queued = { status: 'queued' }
  const inLine = queuePosition => ({ queuePosition, pagesFetched: 0, pagesWaiting: 0, maxPages: 25, elapsedMs: null })
  assert.equal(progressText(queued, inLine(1)), 'Waiting its turn: next in line. One crawl runs at a time.')
  assert.equal(progressText(queued, inLine(3)), 'Waiting its turn: number 3 in line. One crawl runs at a time.')
})

test('with no progress from the server, a line that promises nothing', () => {
  assert.equal(progressText({ status: 'queued' }, null), 'Waiting its turn…')
  assert.equal(progressText(running, null), 'Crawling…')
})

test('no progress line once it has finished', () => {
  for (const status of ['done', 'failed']) assert.equal(progressText({ status }, null), null)
})

test('the running time is in whole seconds, then minutes and seconds', () => {
  assert.deepEqual([0, 999, 1000, 59_999, 60_000, 65_400, 125_000].map(formatElapsed), ['0 s', '0 s', '1 s', '59 s', '1 min 0 s', '1 min 5 s', '2 min 5 s'])
})

test('once done: pages, links and the dates they cover', () => {
  assert.equal(doneText(fake.investigation, summarize(toGraph(fake))),
    '16 pages (10 reached) and 17 links. Dated from 2 May 2019 (marked “earliest found”) to 12 Oct 2026; 9 pages have no date.')

  const summary = { pages: 3, reached: 3, links: 1, dated: 0, undated: 3, oldest: null, newest: null }
  assert.equal(doneText(fake.investigation, summary), '3 pages (3 reached) and 1 link. None of the pages has a date.')

  const allDated = { ...summary, dated: 3, undated: 0, oldest: new Date('2026-10-01T12:00:00Z'), newest: new Date('2026-10-12T12:00:00Z') }
  assert.equal(doneText(fake.investigation, allDated), '3 pages (3 reached) and 1 link. Dated from 1 Oct 2026 (marked “earliest found”) to 12 Oct 2026.')

  const oneUndated = { ...allDated, dated: 2, undated: 1 }
  assert.equal(doneText(fake.investigation, oneUndated), '3 pages (3 reached) and 1 link. Dated from 1 Oct 2026 (marked “earliest found”) to 12 Oct 2026; 1 page has no date.')
  // Every date on one day (here one dated page): no "from 12 Oct 2026 to 12 Oct 2026"
  const oneDay = { ...summary, dated: 1, undated: 2, oldest: new Date('2026-10-12T09:00:00Z'), newest: new Date('2026-10-12T09:00:00Z') }
  assert.equal(doneText(fake.investigation, oneDay), '3 pages (3 reached) and 1 link. Dated 12 Oct 2026 (marked “earliest found”); 2 pages have no date.')
})

test('a crawl the cap or the time limit cut short says how much it left', () => {
  const summary = { pages: 26, reached: 20, links: 30, dated: 0, undated: 26, oldest: null, newest: null }
  const capped = { ...fake.investigation, stopReason: 'pageCap', unfollowed: 6 }
  assert.equal(doneText(capped, summary), '26 pages (20 reached) and 30 links. None of the pages has a date. It stopped at the 25-page cap: 6 pages found but not visited.')

  const outOfTime = { ...fake.investigation, stopReason: 'timeLimit', unfollowed: 1 }
  assert.equal(doneText(outOfTime, summary), '26 pages (20 reached) and 30 links. None of the pages has a date. It stopped at the 90 s time limit: 1 page found but not visited.')
})

test('a crawl that found nothing but the article says so', () => {
  const alone = { pages: 1, reached: 1, links: 0, dated: 1, undated: 0, oldest: new Date('2026-10-12T12:00:00Z'), newest: new Date('2026-10-12T12:00:00Z') }
  assert.equal(doneText(fake.investigation, alone), 'Only the article itself: ClaimTrace found no links in it to follow. It\'s dated 12 Oct 2026.')
  assert.equal(doneText(fake.investigation, { ...alone, dated: 0, undated: 1, oldest: null, newest: null }),
    'Only the article itself: ClaimTrace found no links in it to follow. It has no date.')
})

test('a failed investigation says why: the server stopping, a bug, or the article itself', () => {
  assert.equal(failureText({ stopReason: 'interrupted' }, []),
    'The server stopped before this investigation finished, so none of it was saved. Start it again to see its trail.')
  assert.equal(failureText({ stopReason: 'error' }, []),
    'Something went wrong on the server during this crawl, so none of it was saved. Start it again, or try another article.')

  // The start page failed: the crawler's own reason, as the fake data has them
  const article = (fetchStatus, error) => [{ url: 'https://www.example.com/story', fetchStatus, error }]
  const rows = [
    [article('failed', 'Response failed: 403 Forbidden'), 'Response failed: 403 Forbidden'],
    [article('timedOut', 'Timed out after 10 s'), 'Timed out after 10 s'],
    [article('blockedByRobots', 'Blocked by robots.txt (Disallow: /), not fetched'), 'Blocked by robots.txt (Disallow: /), not fetched'],
    [article('failed', 'Ends with a full stop.'), 'Ends with a full stop'], // no ".." at the end
    [article('notHtml', null), 'Not a web page'], //                        no reason saved: the status in words
    [[], 'no reason was saved']
  ]
  for (const [pages, reason] of rows) {
    assert.equal(failureText({ stopReason: 'complete' }, pages), `The article itself couldn't be used, so there's no trail to follow: ${reason}.`)
  }
})
