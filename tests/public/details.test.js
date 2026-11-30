import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toGraph } from '../../public/graph/graphModel.js'
import { selectionDetails, selectionScope, safeHref, waybackUrl, sentenceParts, earliestFoundText, STATUS_TEXT } from '../../public/graph/details.js'
import { shouldZoom, ZOOM_LIMITS } from '../../public/graph/zoom.js'
import { FETCH_STATUS } from '../../src/models/page.js'

// What the details box says about a selected page or link, what a selection
// highlights, and which events zoom the graph. Run on the made-up investigation.

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'demo', 'fake-investigation.json')
const graph = toGraph(JSON.parse(fs.readFileSync(FAKE, 'utf8')))

const START = 'https://ledger.example/2026/10/12/old-mill-bridge-closes'
const CITY_NEWS = 'https://citygov.example/news/old-mill-bridge-closure'
const STATE_DOT = 'https://statedot.example/bridges/condition-ratings'
const TOPIC = 'https://ledger.example/topics/infrastructure'
const INSPECTION = 'https://citygov.example/reports/old-mill-bridge-inspection-2026'
const RUST_2019 = 'https://riverwatch.example/2019/05/rust-under-old-mill-bridge'
const RIVER_WATCH = 'https://riverwatch.example/2026/10/neighbors-warned-about-old-mill-bridge'

const rowsOf = details => Object.fromEntries(details.rows.map(row => [row.label, row.value]))

test('a selected page shows its title, site, date with its source, status, depth, address and archive', () => {
  const details = selectionDetails(graph, { type: 'page', id: START })
  assert.equal(details.heading, 'Old Mill Bridge closes after inspectors find corroded beams')
  assert.deepEqual(rowsOf(details), {
    Site: 'The Exampleton Ledger',
    Published: '12 Oct 2026 (from schema:datePublished)',
    Status: 'Read, article found',
    Depth: 'The start article',
    Address: START,
    Archive: 'Its history on the Wayback Machine (archive.org; not checked by ClaimTrace)'
  })
  assert.equal(details.rows.find(row => row.label === 'Address').href, START)
  assert.equal(details.rows.find(row => row.label === 'Archive').href, `https://web.archive.org/web/*/${START}`)
})

test('a page that couldn\'t be used says so, with the crawler\'s reason, "No title found" and an unknown date', () => {
  const details = selectionDetails(graph, { type: 'page', id: STATE_DOT })
  assert.equal(details.heading, 'No title found')
  assert.deepEqual(rowsOf(details), {
    Site: 'statedot.example',
    Published: 'Unknown',
    Status: 'Couldn\'t be fetched',
    Why: 'Response failed: 403 Forbidden',
    Depth: '1 link from the start article',
    Address: STATE_DOT,
    // The archive may have a page we couldn't fetch
    Archive: 'Its history on the Wayback Machine (archive.org; not checked by ClaimTrace)'
  })
})

test('only a page that couldn\'t be used has a Why row; a page read without an article has none', () => {
  assert.equal(selectionDetails(graph, { type: 'page', id: TOPIC }).rows.some(row => row.label === 'Why'), false)
  assert.equal(rowsOf(selectionDetails(graph, { type: 'page', id: TOPIC })).Status, 'Read, but no article on the page')
})

test('every fetch status has words, and depth 2 reads "2 links from the start article"', () => {
  for (const status of Object.values(FETCH_STATUS)) assert.ok(STATUS_TEXT[status], status)
  const deep = graph.nodes.find(node => node.depth === 2)
  assert.equal(rowsOf(selectionDetails(graph, { type: 'page', id: deep.id })).Depth, '2 links from the start article')
})

test('a selected link shows the two pages it joins, whether they share a site, its text and its sentence', () => {
  const details = selectionDetails(graph, { type: 'link', id: `${START} -> ${INSPECTION}` })
  assert.equal(details.heading, 'A link')
  assert.deepEqual(rowsOf(details), {
    From: 'Old Mill Bridge closes after inspectors find corroded beams',
    To: 'Old Mill Bridge: 2026 inspection summary',
    Site: 'The pages are on different sites',
    'Link text': 'inspection summary',
    Sentence: 'According to the inspection summary, two support beams have lost a third of their steel to rust.'
  })
  const row = label => details.rows.find(candidate => candidate.label === label)
  // From and To name pages the visitor can go to; the sentence comes split around the link text
  assert.deepEqual(row('From').select, { type: 'page', id: START })
  assert.deepEqual(row('To').select, { type: 'page', id: INSPECTION })
  assert.deepEqual(row('Sentence').parts, {
    before: 'According to the ',
    link: 'inspection summary',
    after: ', two support beams have lost a third of their steel to rust.'
  })
  // Only From and To can be selected
  assert.deepEqual(details.rows.filter(candidate => candidate.select).map(candidate => candidate.label), ['From', 'To'])
})

test('a link between two pages of one site says so', () => {
  const internal = graph.edges.find(edge => edge.isInternal)
  assert.equal(rowsOf(selectionDetails(graph, { type: 'link', id: internal.id })).Site, 'Both pages are on the same site')
})

test('a page lists the links it makes and the links to it, each with the page at the other end, in crawl order', () => {
  const details = selectionDetails(graph, { type: 'page', id: CITY_NEWS })
  const outEdges = graph.edges.filter(edge => edge.source === CITY_NEWS)
  const inEdges = graph.edges.filter(edge => edge.target === CITY_NEWS)
  assert.deepEqual(details.linksOut, outEdges.map(edge => ({
    linkId: edge.id,
    pageId: edge.target,
    label: graph.nodes.find(node => node.id === edge.target).label,
    linkText: edge.linkText
  })))
  assert.deepEqual(details.linksIn, inEdges.map(edge => ({
    linkId: edge.id,
    pageId: edge.source,
    label: graph.nodes.find(node => node.id === edge.source).label,
    linkText: edge.linkText
  })))
  assert.deepEqual(details.linksIn.map(link => link.pageId), [START, RIVER_WATCH])
  assert.equal(details.linksOut.length, 2)
  // The start article links to 9 pages and nothing links to it
  const start = selectionDetails(graph, { type: 'page', id: START })
  assert.equal(start.linksOut.length, 9)
  assert.deepEqual(start.linksIn, [])
})

test('the page with the oldest date says it is the earliest found, never the origin; other pages say nothing', () => {
  const rows = rowsOf(selectionDetails(graph, { type: 'page', id: RUST_2019 }))
  assert.equal(rows['Earliest found'], 'The oldest date among the 7 pages with a date, going by the date each page gives itself. ' +
    'Not necessarily where the claim started: 9 pages have no date and could be older, and older pages may exist that none of these link to.')
  assert.deepEqual(Object.keys(rows).slice(0, 4), ['Site', 'Published', 'Earliest found', 'Status'])
  for (const id of [START, STATE_DOT, TOPIC]) {
    assert.equal('Earliest found' in rowsOf(selectionDetails(graph, { type: 'page', id })), false, id)
  }
})

test('the earliest-found text covers one dated page, a shared day, and no undated pages', () => {
  assert.equal(earliestFoundText({ ids: new Set(['a']), dated: 1, undated: 1 }),
    'The only page here with a date, going by the date each page gives itself. ' +
    'Not necessarily where the claim started: 1 page has no date and could be older, and older pages may exist that none of these link to.')
  assert.equal(earliestFoundText({ ids: new Set(['a', 'b']), dated: 5, undated: 0 }),
    'The oldest date among the 5 pages with a date (2 pages share that day), going by the date each page gives itself. ' +
    'Not necessarily where the claim started: older pages may exist that none of these link to.')
})

test('sentenceParts splits a sentence around the first place the link text appears, or gives null', () => {
  assert.deepEqual(sentenceParts('The report says the report is late.', 'report'), { before: 'The ', link: 'report', after: ' says the report is late.' })
  assert.deepEqual(sentenceParts('Summary.', 'Summary.'), { before: '', link: 'Summary.', after: '' })
  // Exact, as the crawler matched it: another case is a different text
  assert.equal(sentenceParts('The Report is late.', 'report'), null)
  for (const [sentence, linkText] of [['No link here.', 'report'], ['', 'report'], [null, 'report'], ['Some text.', ''], ['Some text.', null]]) {
    assert.equal(sentenceParts(sentence, linkText), null, `${sentence} / ${linkText}`)
  }
})

test('a link whose text isn\'t in its sentence shows the sentence unmarked', () => {
  const odd = toGraph({
    pages: [
      { url: START, depth: 0, fetchStatus: 'ok', title: 'A', siteName: null, date: null, dateSource: null, error: null },
      { url: INSPECTION, depth: 1, fetchStatus: 'ok', title: 'B', siteName: null, date: null, dateSource: null, error: null }
    ],
    links: [{ source: START, target: INSPECTION, linkText: 'the summary', contextSentence: 'A whole paragraph without it.', isInternal: false }]
  })
  const sentence = selectionDetails(odd, { type: 'link', id: `${START} -> ${INSPECTION}` }).rows.find(row => row.label === 'Sentence')
  assert.equal(sentence.value, 'A whole paragraph without it.')
  assert.equal(sentence.parts, null)
})

test('waybackUrl links to the page\'s history on the Wayback Machine, without its #fragment; only http and https', () => {
  assert.equal(waybackUrl('https://ledger.example/a?b=1&c=2'), 'https://web.archive.org/web/*/https://ledger.example/a?b=1&c=2')
  assert.equal(waybackUrl('http://ledger.example/a#comments'), 'https://web.archive.org/web/*/http://ledger.example/a')
  for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'not a url', '']) assert.equal(waybackUrl(url), null, url)
})

test('nothing selected, or a selection that isn\'t in the graph, has no details', () => {
  assert.equal(selectionDetails(graph, null), null)
  assert.equal(selectionDetails(graph, { type: 'page', id: 'https://nowhere.example/' }), null)
  assert.equal(selectionDetails(graph, { type: 'link', id: 'a -> b' }), null)
  assert.equal(selectionDetails(graph, { type: 'something else', id: START }), null)
  assert.equal(selectionDetails(graph, { type: 'something else', id: `${START} -> ${INSPECTION}` }), null)
})

test('a page whose address isn\'t http or https shows it as text, never as a link', () => {
  const unsafe = toGraph({ pages: [{ url: 'javascript:alert(1)', depth: 0, fetchStatus: 'failed', title: null, siteName: null, date: null, dateSource: null, error: 'Invalid url' }], links: [] })
  const details = selectionDetails(unsafe, { type: 'page', id: 'javascript:alert(1)' })
  const address = details.rows.find(row => row.label === 'Address')
  assert.equal(address.value, 'javascript:alert(1)')
  assert.equal(address.href, null)
  // And no archive row: there's no web address to look up
  assert.equal(details.rows.some(row => row.label === 'Archive'), false)
})

test('safeHref only links http and https addresses', () => {
  assert.equal(safeHref('https://ledger.example/a'), 'https://ledger.example/a')
  assert.equal(safeHref('http://ledger.example/a'), 'http://ledger.example/a')
  for (const url of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'not a url', '']) {
    assert.equal(safeHref(url), null, url)
  }
})

test('selecting a page highlights it, the pages it links to and from, and those links', () => {
  const scope = selectionScope(graph.edges, { type: 'page', id: CITY_NEWS })
  // Linked from the start page and River Watch; links to Public Works and the 2025 Ledger story
  assert.deepEqual([...scope.pages].sort(), [
    CITY_NEWS,
    'https://citygov.example/departments/public-works',
    START,
    'https://ledger.example/2025/06/18/council-delays-bridge-repairs',
    'https://riverwatch.example/2026/10/neighbors-warned-about-old-mill-bridge'
  ].sort())
  assert.equal(scope.links.size, 4)
  for (const id of scope.links) assert.ok(id.startsWith(CITY_NEWS) || id.endsWith(CITY_NEWS), id)
})

test('selecting a link highlights it and its two pages; nothing selected highlights nothing', () => {
  const id = `${START} -> ${INSPECTION}`
  const scope = selectionScope(graph.edges, { type: 'link', id })
  assert.deepEqual([...scope.links], [id])
  assert.deepEqual([...scope.pages].sort(), [START, INSPECTION].sort())

  for (const selection of [null, { type: 'link', id: 'a -> b' }]) {
    const empty = selectionScope(graph.edges, selection)
    assert.equal(empty.pages.size + empty.links.size, 0)
  }
})

test('a plain mouse wheel scrolls the page; Ctrl or Cmd with it (or a pinch) zooms', () => {
  assert.equal(shouldZoom({ type: 'wheel', ctrlKey: false, metaKey: false }), false)
  assert.equal(shouldZoom({ type: 'wheel', ctrlKey: true, metaKey: false }), true)
  assert.equal(shouldZoom({ type: 'wheel', ctrlKey: false, metaKey: true }), true)
})

test('dragging with the main button or a finger pans; other buttons and Ctrl+click don\'t', () => {
  assert.equal(shouldZoom({ type: 'mousedown', button: 0, ctrlKey: false }), true)
  assert.equal(shouldZoom({ type: 'touchstart', ctrlKey: false }), true) // touch events have no button
  assert.equal(shouldZoom({ type: 'mousedown', button: 2, ctrlKey: false }), false)
  assert.equal(shouldZoom({ type: 'mousedown', button: 1, ctrlKey: false }), false)
  assert.equal(shouldZoom({ type: 'mousedown', button: 0, ctrlKey: true }), false)
})

test('zoom goes from the whole graph to 8 times, 1.5 times per button press', () => {
  assert.deepEqual({ ...ZOOM_LIMITS }, { min: 1, max: 8, step: 1.5 })
})
