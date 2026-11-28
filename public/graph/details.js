import { formatDate } from './graphModel.js'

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
     plus href when the value is an address to link to.

  A page:  Site, Published, Status, Why (only for a page that
           couldn't be used), Depth, Links, Address
  A link:  From, To, Link text, Sentence
*************************************************************/
export function selectionDetails ({ nodes, edges }, selection) {
  if (!selection) return null
  if (selection.type === 'page') {
    const node = nodes.find(candidate => candidate.id === selection.id)
    return node ? pageDetails(node, edges) : null
  }
  if (selection.type === 'link') {
    const edge = edges.find(candidate => candidate.id === selection.id)
    return edge ? linkDetails(edge, nodes) : null
  }
  return null
}

function pageDetails (node, edges) {
  const out = edges.filter(edge => edge.source === node.id).length
  const in_ = edges.filter(edge => edge.target === node.id).length
  const status = STATUS_TEXT[node.status] ?? node.status

  const rows = [
    { label: 'Site', value: node.site },
    { label: 'Published', value: node.date ? `${formatDate(node.date)} (from ${node.dateSource})` : 'Unknown' },
    { label: 'Status', value: status }
  ]
  // The crawler's own reason, for a page that couldn't be used
  if (!node.reached && node.error) rows.push({ label: 'Why', value: node.error })
  rows.push(
    { label: 'Depth', value: depthText(node.depth) },
    { label: 'Links', value: `Links to ${count(out, 'page')} here; linked from ${count(in_, 'page')}` },
    { label: 'Address', value: node.url, href: safeHref(node.url) }
  )
  return { heading: node.title ?? 'No title found', rows }
}

function linkDetails (edge, nodes) {
  const labelOf = id => nodes.find(node => node.id === id)?.label ?? id
  return {
    heading: 'A link',
    rows: [
      { label: 'From', value: labelOf(edge.source) },
      { label: 'To', value: labelOf(edge.target) },
      { label: 'Link text', value: edge.linkText },
      { label: 'Sentence', value: edge.contextSentence }
    ]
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

