import { formatSummary } from '../extract/findSources.js'
import { FETCH_STATUS, wasFetched } from '../models/page.js'
import { STOP_REASON, INVESTIGATION_STATUS } from '../models/investigation.js'

const WIDTH = 100
const DIVIDER = '='.repeat(WIDTH)
const INDENT = '     '
const STATUS_WIDTH = 'blockedByRobots'.length // the longest fetchStatus, so urls line up

/*************************************************************
printResult(result)
Functionality: Prints one processPage result: the full report for
  an article, or a one-line reason for a page that couldn't be used.

IN: { page, links, body, summary } from processPage
*************************************************************/
export function printResult (result) {
  const { page } = result

  if (!wasFetched(page)) {
    printError(page.requestedUrl, page.error)
  } else if (page.fetchStatus === FETCH_STATUS.NO_ARTICLE) {
    printError(page.url, 'no article body found')
  } else {
    printArticle(result)
  }
}

/*************************************************************
printArticle({ page, links, body, summary })
Functionality: Prints one article's source links in a readable list:
  a header with the url, title, site, author, date, how the body was
  found and the kept/skipped summary, then each link's text, url and
  the sentence around it.
*************************************************************/
export function printArticle ({ page, links, body, summary }) {
  const lines = [DIVIDER, page.url, DIVIDER]

  lines.push(`Title:     ${page.title ?? 'unknown'}`)
  lines.push(`Site:      ${page.siteName ?? 'unknown'}`)
  lines.push(`Author:    ${page.author ?? 'unknown'}`)
  lines.push(`Published: ${page.date ? `${page.date}  (from ${page.dateSource})` : 'unknown'}`)
  lines.push(`Body:      found by ${body.method}, ${body.text.length.toLocaleString()} characters`)
  if (body.method === 'paragraphs') {
    lines.push('Warning: page has no schema text, the body was guessed from its paragraphs')
  }
  if (!body.element) {
    lines.push('Warning: could not find the body element, links were searched across the page')
  }
  lines.push(`Links:     ${formatSummary(summary)}`)
  lines.push('')

  if (links.length === 0) {
    lines.push('  No source links found in the article body.')
    lines.push('')
  }

  links.forEach((link, index) => {
    const number = `${index + 1}.`.padStart(4)
    const kind = link.isInternal ? 'same site' : 'external'

    lines.push(`${number} ${link.linkText}  [${kind}]`)
    lines.push(`${INDENT}${link.target}`)
    for (const line of wrap(`"${link.contextSentence}"`, WIDTH - INDENT.length)) {
      lines.push(`${INDENT}${line}`)
    }
    lines.push('')
  })

  console.log(lines.join('\n'))
}

/*************************************************************
printError(url, message)
Functionality: Prints why a page couldn't be used, in the same
  layout as printArticle
*************************************************************/
export function printError (url, message) {
  console.log([DIVIDER, url, DIVIDER, `Skipped: ${message}`, ''].join('\n'))
}

/*************************************************************
printTotals(results)
Functionality: Prints one closing line for the whole run
IN: array of processPage results
*************************************************************/
export function printTotals (results) {
  const articles = results.filter(result => result.page.fetchStatus === FETCH_STATUS.OK)
  const linkCount = articles.reduce((total, result) => total + result.links.length, 0)

  console.log(DIVIDER)
  console.log(`Done: ${articles.length} of ${results.length} articles processed, ${linkCount} source links found`)
}

/*************************************************************
printCrawlProgress({ page, depth, fetched, maxPages, repeat, requested })
Functionality: One line per page while a crawl runs, so you can see
  it working. Written to stderr, so the report on stdout can still be
  piped or saved on its own. Pages that weren't requested (out of
  scope, blocked by robots.txt) show "-" instead of a fetch number,
  since they didn't use one.

  [ 3/25] depth 1  ok              https://www.example.com/news/story
  [ -/25] depth 1  outOfScope      https://x.com/someone/status/1
  [ -/25] depth 1  blockedByRobots https://www.example.org/private/memo
*************************************************************/
export function printCrawlProgress ({ page, depth, fetched, maxPages, repeat, requested = true }) {
  const number = requested ? String(fetched) : '-'
  const counter = `[${number.padStart(String(maxPages).length)}/${maxPages}]`
  const status = repeat ? 'repeat' : page.fetchStatus
  console.error(`${counter} depth ${depth}  ${status.padEnd(STATUS_WIDTH)} ${page.requestedUrl}`)
}

// Waits shorter than this happen all the time (1 s between pages on one site)
// and aren't worth a line; longer ones would look like the crawl had frozen
const LONG_WAIT_MS = 2000

/*************************************************************
printCrawlWait({ host, ms, crawlDelay })
Functionality: Says why a crawl is pausing, when the pause is long
  enough to notice (2 s or more). Written to stderr with the progress
  lines. Long waits come from a site's robots.txt Crawl-delay.

          waiting 9.8 s before the next request to www.example.org (its robots.txt asks for 10 s between requests)
*************************************************************/
export function printCrawlWait ({ host, ms, crawlDelay }) {
  if (ms < LONG_WAIT_MS) return
  const reason = crawlDelay === null ? '' : ` (its robots.txt asks for ${crawlDelay} s between requests)`
  console.error(`        waiting ${(ms / 1000).toFixed(1)} s before the next request to ${host}${reason}`)
}

/*************************************************************
printCrawl({ investigation, pages, links })
Functionality: Prints a crawl's results: a summary of the run, then
  every page grouped by depth. Each page shows its title, url, site
  and date, and (below depth 0) which page linked to it.
  Only for finished investigations (done or failed): a queued or
  running one has no finish time or pages yet.
*************************************************************/
export function printCrawl ({ investigation, pages, links }) {
  const lines = [DIVIDER, `Crawl: ${investigation.startUrl}`, DIVIDER]

  // An interrupted crawl's finish time is when a restarted server noticed it,
  // which could be days later, so how long it took isn't known
  const seconds = (Date.parse(investigation.finishedAt) - Date.parse(investigation.startedAt)) / 1000
  const took = investigation.stopReason === STOP_REASON.INTERRUPTED ? '' : ` in ${seconds.toFixed(1)}s`
  const waited = `${(investigation.waitedMs / 1000).toFixed(1)}s waiting between requests`
  lines.push(`Status:    ${investigation.status}, ${count(pages.length, 'page')}${took} (${investigation.pagesFetched} fetched, ${waited}, depth ${investigation.maxDepth}, cap ${investigation.maxPages})`)

  const notVisited = `${count(investigation.unfollowed, 'page')} found but not visited`
  // Interrupted and error crawls are failed too, but checked first: they never
  // saved any pages, so the failed branch's pages[0] isn't there
  if (investigation.stopReason === STOP_REASON.INTERRUPTED) {
    lines.push('Stopped:   the server stopped before this crawl finished, so none of its pages were saved')
  } else if (investigation.stopReason === STOP_REASON.ERROR) {
    lines.push('Stopped:   the crawl hit an unexpected error, so none of its pages were saved')
  } else if (investigation.status === INVESTIGATION_STATUS.FAILED) {
    // Nothing was crawled, so "every page was visited" would be untrue. The start page is always pages[0].
    lines.push(`Stopped:   the start page couldn't be fetched (${pages[0].error})`)
  } else if (investigation.stopReason === STOP_REASON.PAGE_CAP) {
    lines.push(`Stopped:   page cap reached, ${notVisited}`)
  } else if (investigation.stopReason === STOP_REASON.TIME_LIMIT) {
    lines.push(`Stopped:   time limit reached (${investigation.timeLimitMs / 1000} s), ${notVisited}`)
  } else {
    lines.push(`Stopped:   every page within depth ${investigation.maxDepth} was visited`)
  }
  lines.push(`Links:     ${links.length} between these pages`)

  const skipped = describeSkipped(pages)
  if (skipped) lines.push(`Skipped:   ${skipped}; kept as pages, not followed`)

  // Number pages in visit order, so "from #2" can point back to them
  const numberOf = new Map(pages.map((page, index) => [page.url, index + 1]))

  for (let depth = 0; depth <= investigation.maxDepth; depth++) {
    const atDepth = pages.filter(page => page.depth === depth)
    if (atDepth.length === 0) continue

    lines.push('', `Depth ${depth}`)
    for (const page of atDepth) {
      lines.push(...describePage(page, numberOf.get(page.url), links, numberOf))
    }
  }

  lines.push('')
  console.log(lines.join('\n'))
}

/*************************************************************
printInvestigationList(summaries)
Functionality: Prints the saved investigations as a table, one row
  each with the start url underneath, or how to save one when there
  are none. Times are shown in UTC, as they're stored.

IN: summaries from listInvestigations: [{ id, startUrl, title, status,
    startedAt, maxDepth, pageCount }], newest first
*************************************************************/
export function printInvestigationList (summaries) {
  if (summaries.length === 0) {
    console.log('No saved investigations yet. Save a crawl with: npm run crawl -- --save <url>')
    return
  }

  const idWidth = Math.max('ID'.length, ...summaries.map(summary => String(summary.id).length))
  const row = (id, started, status, depth, pages, title) =>
    `  ${id.padStart(idWidth)}  ${started.padEnd(16)}  ${status.padEnd(7)}  ${depth.padStart(5)}  ${pages.padStart(5)}  ${title}`
  // The start url goes under the title, so it lines up with it
  const titleColumn = row('', '', '', '', '', '').length

  const lines = [row('ID', 'Started (UTC)', 'Status', 'Depth', 'Pages', 'Title')]
  for (const summary of summaries) {
    const started = summary.startedAt.slice(0, 16).replace('T', ' ') // 2026-11-16T18:57:25.993Z -> 2026-11-16 18:57
    lines.push(
      row(String(summary.id), started, summary.status, String(summary.maxDepth), String(summary.pageCount), summary.title ?? '(no title)'),
      ' '.repeat(titleColumn) + summary.startUrl
    )
  }
  lines.push('', `${count(summaries.length, 'saved investigation')}. Show one again with: npm start -- --show <id>`)
  console.log(lines.join('\n'))
}

// "1 page", "3 pages"
function count (number, noun) {
  return `${number} ${noun}${number === 1 ? '' : 's'}`
}

// "2 out of scope (social media, pdfs, paper sites), 1 blocked by robots.txt",
// leaving out a kind that didn't happen. null when nothing was skipped.
function describeSkipped (pages) {
  const count = status => pages.filter(page => page.fetchStatus === status).length
  const parts = []

  const outOfScope = count(FETCH_STATUS.OUT_OF_SCOPE)
  if (outOfScope > 0) parts.push(`${outOfScope} out of scope (social media, pdfs, paper sites)`)

  const blocked = count(FETCH_STATUS.BLOCKED_BY_ROBOTS)
  if (blocked > 0) parts.push(`${blocked} blocked by robots.txt`)

  return parts.length > 0 ? parts.join(', ') : null
}

// The lines for one page in printCrawl
function describePage (page, number, links, numberOf) {
  const lines = []
  const label = `${String(number).padStart(4)}. [${page.fetchStatus}]`

  if (page.title) {
    lines.push(`${label} ${page.title}`)
    lines.push(`${INDENT}  ${page.url}`)
  } else {
    lines.push(`${label} ${page.url}`)
  }

  if (!wasFetched(page)) {
    lines.push(`${INDENT}  ${page.error}`)
  } else {
    const date = page.date ? `${page.date.slice(0, 10)} (${page.dateSource})` : 'date unknown'
    lines.push(`${INDENT}  ${page.siteName ?? 'site unknown'} | ${date}`)
  }

  const incoming = links.filter(link => link.target === page.url)
  if (incoming.length > 0) {
    const first = incoming[0]
    const more = incoming.length > 1 ? ` (+${incoming.length - 1} more)` : ''
    lines.push(`${INDENT}  from #${numberOf.get(first.source)} "${first.linkText}"${more}`)
  }

  return lines
}

// Breaks long text into lines no wider than width, splitting on spaces
function wrap (text, width) {
  const lines = []
  let line = ''

  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > width) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) lines.push(line)

  return lines
}
