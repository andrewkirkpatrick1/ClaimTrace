import { formatDate, earliestFound } from './graphModel.js'

/*************************************************************
Details and selection
What the page shows about the selected page or link, and which other
pages and links a selection highlights. A selection is
{ type: 'page', id } (id = the page's url), { type: 'link', id }
(id = "source -> target", as toGraph names edges), or null.

Pure functions, like graphModel.js: they return rows of text, and
app.js puts them on the page. Titles, link text and sentences come
from crawled pages, so whatever shows them must treat them as text,
never as HTML (app.js uses textContent).
*************************************************************/

// What each fetch status means, in words
export const STATUS_TEXT = Object.freeze({
  ok: 'Read, article found',
  noArticle: 'Read, but no article on the page',
  failed: 'Couldn\'t be fetched',
  timedOut: 'Took too long to answer',
  notHtml: 'Not a web page',
  outOfScope: 'Not followed: out of scope',
  blockedByRobots: 'Not fetched: robots.txt'
})

/*************************************************************
selectionDetails(graph, selection)
Functionality: The heading and rows for the details box.

OUT: null when nothing is selected, or the selection isn't in the
     graph; otherwise { heading, rows }, each row { label, value }
     plus, on some rows:
       href    - the value is an address to link to
       select  - the value names a page; choosing it selects
                 { type: 'page', id }
       parts   - the sentence split around the link text
                 (sentenceParts), or null when it isn't in it

  A page:  Site, Published, Earliest found (only for the earliest
           pages), Status, Why (only for a page that couldn't be
           used), Depth, Links, Address, Archive (when the address
           is http or https)
           and two lists, linksOut and linksIn, of the page's links,
           each { linkId, pageId, label, linkText }: the link, the
           page at its other end, that page's label, and the link's
           text. In the order the crawl found them.
  A link:  From, To (both with select), Site, Link text,
           Sentence (with parts)
*************************************************************/
export function selectionDetails ({ nodes, edges }, selection) {
  if (!selection) return null
  if (selection.type === 'page') {
    const node = nodes.find(candidate => candidate.id === selection.id)
    return node ? pageDetails(node, nodes, edges) : null
  }
  if (selection.type === 'link') {
    const edge = edges.find(candidate => candidate.id === selection.id)
    return edge ? linkDetails(edge, nodes) : null
  }
  return null
}

function pageDetails (node, nodes, edges) {
  const labelOf = id => nodes.find(other => other.id === id)?.label ?? id
  // Each of the page's links, named by the page at its other end
  const linksOut = edges.filter(edge => edge.source === node.id)
    .map(edge => ({ linkId: edge.id, pageId: edge.target, label: labelOf(edge.target), linkText: edge.linkText }))
  const linksIn = edges.filter(edge => edge.target === node.id)
    .map(edge => ({ linkId: edge.id, pageId: edge.source, label: labelOf(edge.source), linkText: edge.linkText }))
  const status = STATUS_TEXT[node.status] ?? node.status
  const earliest = earliestFound(nodes)

  const rows = [
    { label: 'Site', value: node.site },
    { label: 'Published', value: node.date ? `${formatDate(node.date)} (from ${node.dateSource})` : 'Unknown' }
  ]
  if (earliest?.ids.has(node.id)) rows.push({ label: 'Earliest found', value: earliestFoundText(earliest) })
  rows.push({ label: 'Status', value: status })
  // The crawler's own reason, for a page that couldn't be used
  if (!node.reached && node.error) rows.push({ label: 'Why', value: node.error })
  rows.push(
    { label: 'Depth', value: depthText(node.depth) },
    { label: 'Links', value: `Links to ${count(linksOut.length, 'page')} here; linked from ${count(linksIn.length, 'page')}` },
    { label: 'Address', value: node.url, href: safeHref(node.url) }
  )
  // Also for pages that couldn't be used: the archive may have what we couldn't fetch
  const wayback = waybackUrl(node.url)
  if (wayback) rows.push({ label: 'Archive', value: 'Its history on the Wayback Machine (archive.org; not checked by ClaimTrace)', href: wayback })
  return { heading: node.title ?? 'No title found', rows, linksOut, linksIn }
}

function linkDetails (edge, nodes) {
  const labelOf = id => nodes.find(node => node.id === id)?.label ?? id
  return {
    heading: 'A link',
    rows: [
      { label: 'From', value: labelOf(edge.source), select: { type: 'page', id: edge.source } },
      { label: 'To', value: labelOf(edge.target), select: { type: 'page', id: edge.target } },
      { label: 'Site', value: edge.isInternal ? 'Both pages are on the same site' : 'The pages are on different sites' },
      { label: 'Link text', value: edge.linkText },
      { label: 'Sentence', value: edge.contextSentence, parts: sentenceParts(edge.contextSentence, edge.linkText) }
    ]
  }
}

/*************************************************************
earliestFoundText(earliest)
Functionality: What "earliest found" means, for the page (or pages)
  earliestFound picked: the oldest date among the dated pages, going
  by each page's own date, and not necessarily where the claim
  started, with how many pages have no date and could be older.

IN:  earliest - earliestFound's answer (not null)
*************************************************************/
export function earliestFoundText ({ ids, dated, undated }) {
  const among = dated === 1 ? 'The only page here with a date' : `The oldest date among the ${dated} pages with a date`
  const tie = ids.size > 1 ? ` (${ids.size} pages share that day)` : ''
  const couldBeOlder = undated > 0 ? `${count(undated, 'page')} ${undated === 1 ? 'has' : 'have'} no date and could be older, and ` : ''
  return `${among}${tie}, going by the date each page gives itself. ` +
    `Not necessarily where the claim started: ${couldBeOlder}older pages may exist that none of these link to.`
}

/*************************************************************
sentenceParts(sentence, linkText)
Functionality: The sentence split around the link's text, so the
  page can mark which words were the link.

  The crawler picks the sentence as the one containing the link text
  exactly (findSources.js, both cleaned the same way), so an exact
  search finds it. When the text appears more than once, the first is
  marked: the crawler doesn't record which one was the link. When it
  isn't there at all (the crawler fell back to the whole paragraph
  only if no sentence held it, so this is rare), or either is
  missing, the answer is null and the sentence is shown unmarked.

OUT: { before, link, after } (before + link + after = sentence), or null
*************************************************************/
export function sentenceParts (sentence, linkText) {
  if (!sentence || !linkText) return null
  const at = sentence.indexOf(linkText)
  if (at === -1) return null
  return {
    before: sentence.slice(0, at),
    link: linkText,
    after: sentence.slice(at + linkText.length)
  }
}

function depthText (depth) {
  if (depth === 0) return 'The start article'
  return `${count(depth, 'link')} from the start article`
}

// "1 page", "3 pages"
function count (n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/*************************************************************
safeHref(url)
Functionality: The url if it's safe to link to (http or https), or
  null. Crawled addresses are http(s), but a javascript: address in a
  link would run code when clicked, so nothing else is ever linked.
*************************************************************/
export function safeHref (url) {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

/*************************************************************
waybackUrl(url)
Functionality: The address of a page's history on the Wayback
  Machine (the Internet Archive's copies of it, by date), for the
  visitor to open. ClaimTrace only links there: it never asks the
  archive anything, so it doesn't know whether any copies exist.

  The #fragment is dropped: in the Wayback address it would be read
  as a fragment of that address, not part of the page's. Crawled
  addresses have none (normalizeUrl removes it), but this doesn't
  depend on that.

OUT: the Wayback address: https://web.archive.org/web/, a star
     (any date), a slash, then the url. Or null for an address that
     isn't http or https (safeHref)
*************************************************************/
export function waybackUrl (url) {
  if (!safeHref(url)) return null
  const address = new URL(url)
  address.hash = ''
  return `https://web.archive.org/web/*/${address.href}`
}

/*************************************************************
selectionScope(edges, selection)
Functionality: What a selection highlights, the rest being dimmed.
  A page: itself, the pages it links to and from, and those links.
  A link: itself and the two pages it joins.

OUT: { pages: Set of page ids, links: Set of link ids }, both empty
     when nothing is selected
*************************************************************/
export function selectionScope (edges, selection) {
  const pages = new Set()
  const links = new Set()
  if (selection?.type === 'page') {
    pages.add(selection.id)
    for (const edge of edges) {
      if (edge.source === selection.id || edge.target === selection.id) {
        links.add(edge.id)
        pages.add(edge.source)
        pages.add(edge.target)
      }
    }
  } else if (selection?.type === 'link') {
    const edge = edges.find(candidate => candidate.id === selection.id)
    if (edge) {
      links.add(edge.id)
      pages.add(edge.source)
      pages.add(edge.target)
    }
  }
  return { pages, links }
}

