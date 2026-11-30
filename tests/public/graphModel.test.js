import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toGraph, parseDate, formatDate, hostName, shortUrl, dateExtent, summarize, earliestFound, pageLabel, LABEL_MODES, REACHED_STATUSES } from '../../public/graph/graphModel.js'
import { createPage, FETCH_STATUS, wasFetched } from '../../src/models/page.js'
import { createLink } from '../../src/models/link.js'

// The graph page's model is plain JavaScript with no page or D3 in it, so these
// tests import it straight from public/. The pages and links are built with the
// real models, so they have exactly the fields the API sends.

const START = 'https://www.ledger.example/2026/10/12/story'
const page = (url, fetchStatus, metadata = {}, depth = 1) => createPage({ url, depth, fetchStatus, metadata })

test('every page becomes a node, keyed by its url, in the same order; only pages[0] is the start', () => {
  const pages = [
    page(START, FETCH_STATUS.OK, { title: 'Start', siteName: 'The Ledger', date: '2026-10-12T14:30:00.000Z', dateSource: 'schema:datePublished' }, 0),
    page('https://citygov.example/news', FETCH_STATUS.OK, { title: 'City news' })
  ]
  const { nodes } = toGraph({ pages, links: [] })

  assert.deepEqual(nodes.map(node => node.id), [START, 'https://citygov.example/news'])
  assert.deepEqual(nodes[0], {
    id: START,
    url: START,
    title: 'Start',
    label: 'Start',
    site: 'The Ledger',
    date: new Date('2026-10-12T14:30:00.000Z'),
    dateSource: 'schema:datePublished',
    depth: 0,
    status: 'ok',
    reached: true,
    error: null,
    isStart: true
  })
  assert.equal(nodes[1].isStart, false)
})

test('a page with no title or site name is labeled by its url and host name, but its title stays null', () => {
  const { nodes } = toGraph({ pages: [page('https://www.statedot.example/bridges/ratings/', FETCH_STATUS.FAILED)], links: [] })
  assert.equal(nodes[0].title, null)
  assert.equal(nodes[0].label, 'statedot.example/bridges/ratings')
  assert.equal(nodes[0].site, 'statedot.example')
})

test('only pages that were downloaded count as reached, exactly as wasFetched in src/models decides', () => {
  for (const status of Object.values(FETCH_STATUS)) {
    const { nodes } = toGraph({ pages: [page(START, status)], links: [] })
    assert.equal(nodes[0].reached, wasFetched({ fetchStatus: status }), status)
  }
  assert.deepEqual([...REACHED_STATUSES].sort(), Object.values(FETCH_STATUS).filter(status => wasFetched({ fetchStatus: status })).sort())
})

test('a missing or unreadable date is null, never guessed, and then it has no date source', () => {
  const { nodes } = toGraph({
    pages: [
      page('https://a.example/1', FETCH_STATUS.OK, { date: null }),
      page('https://a.example/2', FETCH_STATUS.OK, { date: 'not a date', dateSource: 'meta:Date' })
    ],
    links: []
  })
  for (const node of nodes) {
    assert.equal(node.date, null, node.id)
    assert.equal(node.dateSource, null, node.id)
  }
})

test('parseDate reads ISO dates and gives null for anything else', () => {
  assert.deepEqual(parseDate('2019-05-02T12:00:00.000Z'), new Date(Date.UTC(2019, 4, 2, 12)))
  assert.deepEqual(parseDate('2024-03-14'), new Date(Date.UTC(2024, 2, 14)))
  for (const text of [null, undefined, '', 'yesterday', '2024-13-45', 1715000000000]) {
    assert.equal(parseDate(text), null, String(text))
  }
})

test('hostName and shortUrl drop https:// and www., and leave text that isn\'t a url as it is', () => {
  assert.equal(hostName('https://www.ledger.example/a'), 'ledger.example')
  assert.equal(hostName('https://news.ledger.example/a'), 'news.ledger.example')
  assert.equal(shortUrl('https://www.ledger.example/topics/x/'), 'ledger.example/topics/x')
  assert.equal(shortUrl('https://ledger.example/'), 'ledger.example')
  assert.equal(hostName('not a url'), 'not a url')
  assert.equal(shortUrl('not a url'), 'not a url')
})

test('every link becomes an edge with its text and sentence, identified by its two ends', () => {
  const pages = [page(START, FETCH_STATUS.OK, {}, 0), page('https://citygov.example/news', FETCH_STATUS.OK)]
  const links = [createLink(START, 'https://citygov.example/news', 'closed the bridge', 'The city closed the bridge.', false)]
  const { edges } = toGraph({ pages, links })
  assert.deepEqual(edges, [{
    id: `${START} -> https://citygov.example/news`,
    source: START,
    target: 'https://citygov.example/news',
    linkText: 'closed the bridge',
    contextSentence: 'The city closed the bridge.',
    isInternal: false
  }])
})

test('a link to or from a url that isn\'t one of the pages throws, naming it', () => {
  const pages = [page(START, FETCH_STATUS.OK, {}, 0)]
  assert.throws(() => toGraph({ pages, links: [createLink(START, 'https://missing.example/', 'x', 'x', false)] }), /isn't one of the pages: https:\/\/missing\.example\//)
  assert.throws(() => toGraph({ pages, links: [createLink('https://missing.example/', START, 'x', 'x', false)] }), /isn't one of the pages: https:\/\/missing\.example\//)
})

test('two pages with the same url throw', () => {
  const pages = [page(START, FETCH_STATUS.OK, {}, 0), page(START, FETCH_STATUS.OK)]
  assert.throws(() => toGraph({ pages, links: [] }), /appears twice/)
})

test('dateExtent is the oldest and newest date, ignoring pages without one', () => {
  const { nodes } = toGraph({
    pages: [
      page('https://a.example/1', FETCH_STATUS.OK, { date: '2026-10-12T14:30:00.000Z' }),
      page('https://a.example/2', FETCH_STATUS.FAILED),
      page('https://a.example/3', FETCH_STATUS.OK, { date: '2019-05-02T12:00:00.000Z' }),
      page('https://a.example/4', FETCH_STATUS.OK, { date: '2024-03-14T00:00:00.000Z' })
    ],
    links: []
  })
  assert.deepEqual(dateExtent(nodes), [new Date('2019-05-02T12:00:00.000Z'), new Date('2026-10-12T14:30:00.000Z')])
})

test('dateExtent with a single date (or several the same) widens it by a day each side; with none it\'s null', () => {
  const day = '2026-10-12T00:00:00.000Z'
  const one = toGraph({ pages: [page('https://a.example/1', FETCH_STATUS.OK, { date: day }), page('https://a.example/2', FETCH_STATUS.OK, { date: day })], links: [] })
  assert.deepEqual(dateExtent(one.nodes), [new Date('2026-10-11T00:00:00.000Z'), new Date('2026-10-13T00:00:00.000Z')])

  const none = toGraph({ pages: [page('https://a.example/1', FETCH_STATUS.FAILED)], links: [] })
  assert.equal(dateExtent(none.nodes), null)
  assert.equal(dateExtent([]), null)
})

test('summarize counts pages, links, reached and dated pages, and gives the date range', () => {
  const graph = toGraph({
    pages: [
      page(START, FETCH_STATUS.OK, { date: '2026-10-12T14:30:00.000Z' }, 0),
      page('https://a.example/old', FETCH_STATUS.OK, { date: '2019-05-02T12:00:00.000Z' }),
      page('https://a.example/undated', FETCH_STATUS.NO_ARTICLE),
      page('https://a.example/failed', FETCH_STATUS.FAILED)
    ],
    links: [createLink(START, 'https://a.example/old', 'x', 'x', false)]
  })
  assert.deepEqual(summarize(graph), {
    pages: 4,
    links: 1,
    reached: 3,
    dated: 2,
    undated: 2,
    oldest: new Date('2019-05-02T12:00:00.000Z'),
    newest: new Date('2026-10-12T14:30:00.000Z')
  })

  const undated = summarize(toGraph({ pages: [page(START, FETCH_STATUS.FAILED, {}, 0)], links: [] }))
  assert.equal(undated.oldest, null)
  assert.equal(undated.newest, null)
  assert.equal(undated.dated, 0)
})

test('formatDate writes a date as people read it, on its UTC day whatever the local zone', () => {
  assert.equal(formatDate(new Date('2019-05-02T12:00:00.000Z')), '2 May 2019')
  assert.equal(formatDate(new Date('2026-10-12T23:30:00.000Z')), '12 Oct 2026')
  assert.equal(formatDate(new Date('2026-10-12T00:10:00.000Z')), '12 Oct 2026')
})

// Pages with these dates (null = no date), START first
const datedGraph = dates => toGraph({
  pages: dates.map((date, index) => page(index === 0 ? START : `https://a.example/${index}`, FETCH_STATUS.OK, { date }, index === 0 ? 0 : 1)),
  links: []
})

test('earliestFound is the page with the oldest date, with how many pages have a date and how many don\'t', () => {
  const graph = datedGraph(['2026-10-12T14:30:00.000Z', '2019-05-02T12:00:00.000Z', null, '2024-03-14T00:00:00.000Z', null])
  assert.deepEqual(earliestFound(graph.nodes), {
    ids: new Set(['https://a.example/1']),
    date: new Date('2019-05-02T12:00:00.000Z'),
    dated: 3,
    undated: 2
  })
})

test('pages on the earliest UTC day are all earliest found, whatever their time; the next day isn\'t', () => {
  // 00:00 (a page giving only its day) and 18:20 on 2 May; 3 May at 00:00 is a day later
  const graph = datedGraph(['2019-05-02T18:20:00.000Z', '2019-05-03T00:00:00.000Z', '2019-05-02T00:00:00.000Z', '2019-05-02T23:59:59.999Z'])
  const earliest = earliestFound(graph.nodes)
  assert.deepEqual(earliest.ids, new Set([START, 'https://a.example/2', 'https://a.example/3']))
  // The date is the oldest of them, to the second
  assert.deepEqual(earliest.date, new Date('2019-05-02T00:00:00.000Z'))
})

test('the start page can be earliest found; with no dated page there is none', () => {
  assert.deepEqual(earliestFound(datedGraph(['2019-05-02T12:00:00.000Z', '2026-10-12T14:30:00.000Z']).nodes).ids, new Set([START]))
  assert.equal(earliestFound(datedGraph([null, null]).nodes), null)
  assert.equal(earliestFound([]), null)
})

test('pages are labeled by site, or by title (or address without one) when the visitor switches', () => {
  const { nodes } = toGraph({
    pages: [
      page(START, FETCH_STATUS.OK, { title: 'Bridge closes', siteName: 'The Ledger' }, 0),
      page('https://www.statedot.example/bridges/ratings/', FETCH_STATUS.FAILED)
    ],
    links: []
  })
  assert.deepEqual(LABEL_MODES, ['site', 'title'])
  assert.deepEqual(nodes.map(node => pageLabel(node, 'site')), ['The Ledger', 'statedot.example'])
  assert.deepEqual(nodes.map(node => pageLabel(node, 'title')), ['Bridge closes', 'statedot.example/bridges/ratings'])
  assert.equal(pageLabel(nodes[0], 'anything else'), 'The Ledger')
})
