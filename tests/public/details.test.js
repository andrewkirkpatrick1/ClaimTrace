import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toGraph } from '../../public/graph/graphModel.js'
import { selectionDetails, selectionScope, safeHref, STATUS_TEXT } from '../../public/graph/details.js'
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

const rowsOf = details => Object.fromEntries(details.rows.map(row => [row.label, row.value]))

test('a selected page shows its title, site, date with its source, status, depth, links and address', () => {
  const details = selectionDetails(graph, { type: 'page', id: START })
  assert.equal(details.heading, 'Old Mill Bridge closes after inspectors find corroded beams')
  assert.deepEqual(rowsOf(details), {
    Site: 'The Exampleton Ledger',
    Published: '12 Oct 2026 (from schema:datePublished)',
    Status: 'Read, article found',
    Depth: 'The start article',
    Links: 'Links to 9 pages here; linked from 0 pages',
    Address: START
  })
  assert.equal(details.rows.find(row => row.label === 'Address').href, START)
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
    Links: 'Links to 0 pages here; linked from 1 page',
    Address: STATE_DOT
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

test('a selected link shows the two pages it joins, its text and its sentence', () => {
  const details = selectionDetails(graph, { type: 'link', id: `${START} -> ${INSPECTION}` })
  assert.equal(details.heading, 'A link')
  assert.deepEqual(rowsOf(details), {
    From: 'Old Mill Bridge closes after inspectors find corroded beams',
    To: 'Old Mill Bridge: 2026 inspection summary',
    'Link text': 'inspection summary',
    Sentence: 'According to the inspection summary, two support beams have lost a third of their steel to rust.'
  })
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
  const address = selectionDetails(unsafe, { type: 'page', id: 'javascript:alert(1)' }).rows.find(row => row.label === 'Address')
  assert.equal(address.value, 'javascript:alert(1)')
  assert.equal(address.href, null)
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
