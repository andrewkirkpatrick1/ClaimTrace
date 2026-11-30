import { formatDate } from '../graph/graphModel.js'
import { STATUS_TEXT } from '../graph/details.js'

/*************************************************************
Messages
The sentences the page shows about an investigation: how far it has
got while it runs, what it found once it's done, and why it failed.

Pure functions, like details.js: they return text, and app.js puts
it on the page (with textContent). Crawled text (a page's error
message) is used as text, never as HTML.
*************************************************************/

/*************************************************************
progressText(investigation, progress)
Functionality: The progress line while an investigation is queued
  or running, from the API's progress object:
    "Waiting its turn: number 2 in line. One crawl runs at a time."
    "Fetching the article… · 1 s"
    "Fetched 8 of 19 pages found so far · 14 s"
    "Fetched 9 of 25 pages, the most it fetches (31 found so far) · 20 s"

  pagesFetched + pagesWaiting is every page found so far (the "19"),
  so it grows as links turn up. Past maxPages, the crawl won't fetch
  them all, so the line says the cap instead.

IN:  investigation - from the API (only status is used)
     progress      - { queuePosition, pagesFetched, pagesWaiting,
                     maxPages, elapsedMs }, or null
OUT: the line, or null when the investigation isn't queued or running
*************************************************************/
export function progressText ({ status }, progress) {
  if (status === 'queued') return queuedText(progress)
  if (status !== 'running') return null
  // No progress means the server no longer has the crawl in memory; the next
  // answer will say how it ended
  if (!progress) return 'Crawling…'

  const { pagesFetched: fetched, pagesWaiting: waiting, maxPages, elapsedMs } = progress
  const found = fetched + waiting
  let line
  if (fetched === 0) line = 'Fetching the article…'
  else if (found <= maxPages) line = `Fetched ${fetched} of ${count(found, 'page')} found so far`
  else line = `Fetched ${fetched} of ${maxPages} pages, the most it fetches (${found} found so far)`

  return elapsedMs === null ? line : `${line} · ${formatElapsed(elapsedMs)}`
}

function queuedText (progress) {
  const position = progress?.queuePosition
  if (!position) return 'Waiting its turn…'
  const place = position === 1 ? 'next in line' : `number ${position} in line`
  return `Waiting its turn: ${place}. One crawl runs at a time.`
}

/*************************************************************
formatElapsed(ms)
Functionality: A running time, in whole seconds: "14 s", "1 min 5 s".
*************************************************************/
export function formatElapsed (ms) {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

/*************************************************************
doneText(investigation, summary)
Functionality: What a finished investigation found, in a line or
  two, from summarize() in graphModel.js:
    "16 pages (10 reached) and 17 links. Dated from 2 May 2019
    (marked "earliest found") to 12 Oct 2026; 9 pages have no date."
  plus, when the page cap or the time limit cut the crawl short, how
  many pages were found but never visited (the overview's rule: say
  what went unfollowed). A crawl that found nothing but the article
  says that, rather than drawing one dot without a word.

IN:  investigation - from the API: stopReason, unfollowed, maxPages, timeLimitMs
     summary       - from summarize(graph)
OUT: the text
*************************************************************/
export function doneText (investigation, summary) {
  const found = summary.pages === 1 ? onlyTheArticle(summary) : describe(summary)
  const stopped = stoppedText(investigation)
  return stopped ? `${found} ${stopped}` : found
}

// "16 pages (10 reached) and 17 links. Dated from ... (marked "earliest found") to ...;
// 9 pages have no date." The oldest date is the page (or pages) the graph marks
function describe ({ pages, reached, links, dated, undated, oldest, newest }) {
  const counts = `${pages} pages (${reached} reached) and ${count(links, 'link')}.`
  if (dated === 0) return `${counts} None of the pages has a date.`
  // One day only (a single dated page, or all on the same day): no "from ... to" the same date
  const range = formatDate(oldest) === formatDate(newest)
    ? `Dated ${formatDate(oldest)} (marked “earliest found”)`
    : `Dated from ${formatDate(oldest)} (marked “earliest found”) to ${formatDate(newest)}`
  return undated === 0 ? `${counts} ${range}.` : `${counts} ${range}; ${undated} ${undated === 1 ? 'page has' : 'pages have'} no date.`
}

function onlyTheArticle ({ oldest }) {
  const date = oldest ? `It's dated ${formatDate(oldest)}.` : 'It has no date.'
  return `Only the article itself: ClaimTrace found no links in it to follow. ${date}`
}

// Why the crawl stopped early, or null if it visited everything it found
function stoppedText ({ stopReason, unfollowed, maxPages, timeLimitMs }) {
  const left = `${count(unfollowed, 'page')} found but not visited.`
  if (stopReason === 'pageCap') return `It stopped at the ${maxPages}-page cap: ${left}`
  if (stopReason === 'timeLimit') return `It stopped at the ${timeLimitMs / 1000} s time limit: ${left}`
  return null
}

/*************************************************************
failureText(investigation, pages)
Functionality: Why a failed investigation has no trail to show:
  - interrupted: the server stopped part way, so nothing was saved
  - error: the crawl broke on the server (a bug), nothing was saved
  - anything else: the article itself couldn't be used, and the
    crawler's own reason for it ("Response failed: 403 Forbidden")

IN:  investigation - from the API (stopReason is used)
     pages         - the investigation's pages; pages[0] is the article
OUT: the text
*************************************************************/
export function failureText ({ stopReason }, pages) {
  if (stopReason === 'interrupted') {
    return 'The server stopped before this investigation finished, so none of it was saved. Start it again to see its trail.'
  }
  if (stopReason === 'error') {
    return 'Something went wrong on the server during this crawl, so none of it was saved. Start it again, or try another article.'
  }
  const article = pages[0]
  const reason = article?.error ?? STATUS_TEXT[article?.fetchStatus] ?? 'no reason was saved'
  return `The article itself couldn't be used, so there's no trail to follow: ${reason.replace(/\.$/, '')}.`
}

// "1 page", "3 pages"
function count (n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}
