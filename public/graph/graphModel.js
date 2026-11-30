/*************************************************************
Graph model
Turns an investigation, as GET /api/investigations/:id returns it
({ investigation, progress, pages, links }), into what the graph
draws: nodes (pages) and edges (links), plus the range of dates the
date axis has to cover.

Pure functions: no page elements, no D3, nothing fetched. They only
take data and return data, so the tests import this file directly
(tests/public/graphModel.test.js), and the drawing code stays about
drawing.
*************************************************************/

/*************************************************************
The fetch statuses that mean the page was downloaded, so it has a
title, site and maybe a date. Every other status (failed, timedOut,
notHtml, outOfScope, blockedByRobots) is a page that couldn't be
used, drawn greyed out.

The same rule as wasFetched in src/models/page.js. The browser can't
import from src/ (only public/ is sent), so it's written out again
here, and a test checks the two agree for every status.
*************************************************************/
export const REACHED_STATUSES = Object.freeze(['ok', 'noArticle'])

const DAY_MS = 24 * 60 * 60 * 1000

/*************************************************************
toGraph({ pages, links })
Functionality: The nodes and edges for an investigation.

IN:  pages - in visit order; pages[0] is always the start page
     links - { source, target, linkText, contextSentence, isInternal },
             source and target being page urls
OUT: { nodes, edges }
     node: {
       id         - the page's url (unique within an investigation)
       url
       title      - as found, or null: "no title" is shown as such
       label      - the text to draw: the title, or the url without
                    https:// and www. when there's no title
       site       - the site's name, or its host name when not known
       date       - a Date, or null when unknown (never guessed)
       dateSource - where the date came from, null without a date
       depth      - links away from the start page (start = 0)
       status     - the page's fetchStatus
       reached    - true if it was downloaded (REACHED_STATUSES)
       error      - why it couldn't be used, or null
       isStart    - true only for the start page
     }
     edge: { id, source, target, linkText, contextSentence, isInternal }
       id is "source -> target" (a page links to another at most once)

  Throws if two pages have the same url, or a link's source or target
  isn't one of the pages: the API never sends either, so that's a bug
  to see straight away, not something to draw around.
*************************************************************/
export function toGraph ({ pages, links }) {
  const nodes = pages.map((page, index) => toNode(page, index === 0))

  const byId = new Map()
  for (const node of nodes) {
    if (byId.has(node.id)) throw new Error(`The page ${node.id} appears twice`)
    byId.set(node.id, node)
  }

  const edges = links.map(link => {
    for (const end of [link.source, link.target]) {
      if (!byId.has(end)) throw new Error(`A link from ${link.source} to ${link.target} has an end that isn't one of the pages: ${end}`)
    }
    return {
      id: `${link.source} -> ${link.target}`,
      source: link.source,
      target: link.target,
      linkText: link.linkText,
      contextSentence: link.contextSentence,
      isInternal: link.isInternal
    }
  })

  return { nodes, edges }
}

function toNode (page, isStart) {
  const date = parseDate(page.date)
  return {
    id: page.url,
    url: page.url,
    title: page.title,
    label: page.title ?? shortUrl(page.url),
    site: page.siteName ?? hostName(page.url),
    date,
    dateSource: date ? page.dateSource : null,
    depth: page.depth,
    status: page.fetchStatus,
    reached: REACHED_STATUSES.includes(page.fetchStatus),
    error: page.error,
    isStart
  }
}

/*************************************************************
parseDate(text)
Functionality: The Date an ISO date text stands for, or null when
  there's no date or it can't be read. A date that can't be read is
  shown as unknown, the same as a missing one, never as a guess.
*************************************************************/
export function parseDate (text) {
  if (typeof text !== 'string' || text === '') return null
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? null : date
}

/*************************************************************
formatDate(date)
Functionality: A date as people read it: "2 May 2019". In UTC, the
  zone the dates are stored in: shown in a zone behind UTC, a page
  dated just after midnight would otherwise show the day before.
*************************************************************/
export function formatDate (date) {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/*************************************************************
hostName(url) / shortUrl(url)
Functionality: Short ways to name a page with no site name or title.
  hostName: "www.ledger.example" -> "ledger.example"
  shortUrl: "https://www.ledger.example/topics/x/" -> "ledger.example/topics/x"
  Text that isn't a url is returned as it is.
*************************************************************/
export function hostName (url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export function shortUrl (url) {
  try {
    const { pathname } = new URL(url)
    return (hostName(url) + pathname).replace(/\/$/, '')
  } catch {
    return url
  }
}

/*************************************************************
dateExtent(nodes)
Functionality: The oldest and newest dates among the nodes, which
  the date axis has to cover, or null when no node has a date (then
  there's no axis, only the "date unknown" lane).
  When every dated node has the same date, a day is added on each
  side, so the axis has some width and the page sits in its middle.

OUT: [oldest, newest] as Dates, or null
*************************************************************/
export function dateExtent (nodes) {
  const times = nodes.filter(node => node.date).map(node => node.date.getTime())
  if (times.length === 0) return null

  const oldest = Math.min(...times)
  const newest = Math.max(...times)
  if (oldest === newest) return [new Date(oldest - DAY_MS), new Date(newest + DAY_MS)]
  return [new Date(oldest), new Date(newest)]
}

/*************************************************************
summarize({ nodes, edges })
Functionality: The numbers for a one-line description of a graph.

OUT: { pages, links, reached, dated, undated, oldest, newest }
     oldest / newest - the dated pages' range (Dates), null if none
*************************************************************/
export function summarize ({ nodes, edges }) {
  const dated = nodes.filter(node => node.date)
  const times = dated.map(node => node.date.getTime())
  return {
    pages: nodes.length,
    links: edges.length,
    reached: nodes.filter(node => node.reached).length,
    dated: dated.length,
    undated: nodes.length - dated.length,
    oldest: dated.length ? new Date(Math.min(...times)) : null,
    newest: dated.length ? new Date(Math.max(...times)) : null
  }
}

/*************************************************************
earliestFound(nodes)
Functionality: The page (or pages) with the oldest date: what the
  graph marks "earliest found". Only that: the oldest date among the
  pages this trail reached, by the date each page gives itself. It's
  never called the origin, since an older page may exist that none of
  these link to, and pages with no date could be older too.

  Compared by UTC day, not to the second: dates are shown as days,
  and many pages only give a day (stored as midnight), so the time of
  day says more about the page's metadata than about which came first.
  Every page on the earliest day is marked: picking one would be
  arbitrary, and nobody looking at two "2 May 2019" pages could see
  why one won.

  Only pages with a date take part, the same pages the date axis
  places. Pages that couldn't be used have no date (the crawler had
  nothing to read one from), so in practice they never take part.

OUT: null when no page has a date, otherwise
     { ids      - Set of the earliest pages' ids
       date     - the oldest date (a Date)
       dated    - how many pages have a date
       undated  - how many don't (any of them could be older) }
*************************************************************/
export function earliestFound (nodes) {
  const dated = nodes.filter(node => node.date)
  if (dated.length === 0) return null

  const oldest = Math.min(...dated.map(node => node.date.getTime()))
  const firstDay = utcDay(oldest)
  return {
    ids: new Set(dated.filter(node => utcDay(node.date.getTime()) === firstDay).map(node => node.id)),
    date: new Date(oldest),
    dated: dated.length,
    undated: nodes.length - dated.length
  }
}

// The day a time falls on, in UTC, as a number of days since 1970
function utcDay (time) {
  return Math.floor(time / DAY_MS)
}

/*************************************************************
LABEL_MODES / pageLabel(node, mode)
Functionality: What's written under a page in the graph: its site's
  name ('site', the default), or its title, or its address when it
  has no title ('title'). Sites say where the trail goes at a glance;
  titles tell apart pages from the same site (a real crawl had seven
  pages all labeled "Energy.gov"). The visitor switches between them.
  Any other mode reads as 'site'.
*************************************************************/
export const LABEL_MODES = Object.freeze(['site', 'title'])

export function pageLabel (node, mode) {
  return mode === 'title' ? node.label : node.site
}
