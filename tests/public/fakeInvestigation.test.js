import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInvestigation, INVESTIGATION_STATUS, STOP_REASON } from '../../src/models/investigation.js'
import { createPage, FETCH_STATUS, wasFetched } from '../../src/models/page.js'
import { createLink } from '../../src/models/link.js'
import { toGraph, dateExtent } from '../../public/graph/graphModel.js'

// The graph page is built on made-up data (public/demo/fake-investigation.json)
// until Milestone 7 connects it to real crawls. These check the data could have
// come from GET /api/investigations/:id: the same fields as the real models, and
// the rules a real crawl keeps. If a model gains a field, the first test fails
// until the made-up data has it too.

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'demo', 'fake-investigation.json')
const data = JSON.parse(fs.readFileSync(FILE, 'utf8'))
const { investigation, pages, links } = data

const fieldsOf = object => Object.keys(object)

test('it has exactly the fields the API sends, in the same order', () => {
  assert.deepEqual(fieldsOf(data), ['investigation', 'progress', 'pages', 'links'])
  assert.equal(data.progress, null, 'a finished investigation has no progress')

  const investigationFields = fieldsOf(createInvestigation({ startUrl: 'https://a.example/', maxDepth: 2, maxPages: 25, timeLimitMs: 90000 }))
  assert.deepEqual(fieldsOf(investigation), ['id', ...investigationFields])

  const pageFields = fieldsOf(createPage({ url: 'https://a.example/', fetchStatus: FETCH_STATUS.OK }))
  for (const page of pages) assert.deepEqual(fieldsOf(page), pageFields, page.url)

  const linkFields = fieldsOf(createLink('https://a.example/', 'https://b.example/', 'text', 'sentence', false))
  for (const link of links) assert.deepEqual(fieldsOf(link), linkFields, `${link.source} -> ${link.target}`)
})

test('the investigation is a finished crawl whose numbers match its pages', () => {
  assert.equal(investigation.status, INVESTIGATION_STATUS.DONE)
  assert.equal(investigation.stopReason, STOP_REASON.COMPLETE)
  assert.ok(new Date(investigation.finishedAt) > new Date(investigation.startedAt))
  assert.ok(pages.length <= investigation.maxPages)

  // Every page counts toward the cap except the ones never requested
  const notRequested = [FETCH_STATUS.OUT_OF_SCOPE, FETCH_STATUS.BLOCKED_BY_ROBOTS]
  assert.equal(investigation.pagesFetched, pages.filter(page => !notRequested.includes(page.fetchStatus)).length)
})

test('the pages are what a crawl from the start page could find', () => {
  assert.equal(pages[0].url, investigation.startUrl, 'the start page comes first')
  assert.equal(pages[0].depth, 0)
  assert.ok(pages.slice(1).every(page => page.depth >= 1 && page.depth <= investigation.maxDepth))
  assert.equal(new Set(pages.map(page => page.url)).size, pages.length, 'each url once')

  // Breadth-first: no page is recorded before a page nearer the start, except
  // that out-of-scope pages are recorded as soon as they're found
  const fetchedDepths = pages.filter(page => page.fetchStatus !== FETCH_STATUS.OUT_OF_SCOPE).map(page => page.depth)
  assert.deepEqual(fetchedDepths, [...fetchedDepths].sort((a, b) => a - b))
})

test('pages that weren\'t downloaded have no title, site or date, and say why', () => {
  for (const page of pages) {
    if (wasFetched(page)) {
      assert.equal(page.error, null, page.url)
      assert.ok(page.title, page.url)
      assert.ok(page.siteName, page.url)
    } else {
      assert.ok(page.error, page.url)
      for (const field of ['title', 'titleSource', 'siteName', 'author', 'date', 'dateSource']) {
        assert.equal(page[field], null, `${page.url} ${field}`)
      }
    }
    // A date always says where it came from, and is a real ISO date
    assert.equal(page.date === null, page.dateSource === null, page.url)
    if (page.date) assert.equal(new Date(page.date).toISOString(), page.date, page.url)
  }
})

test('every link joins two different pages, once, from a page whose links were followed', () => {
  const byUrl = new Map(pages.map(page => [page.url, page]))
  const seen = new Set()
  for (const link of links) {
    const source = byUrl.get(link.source)
    const target = byUrl.get(link.target)
    assert.ok(source && target, `${link.source} -> ${link.target}`)
    assert.notEqual(link.source, link.target)
    assert.ok(wasFetched(source), `${link.source} wasn't downloaded, so it has no links`)
    assert.ok(source.depth < investigation.maxDepth, `${link.source} is at the deepest level, whose links aren't followed`)
    assert.ok(target.depth <= source.depth + 1, `${link.target} is too deep for a link from ${link.source}`)
    assert.equal(link.isInternal, new URL(link.source).hostname === new URL(link.target).hostname, `${link.source} -> ${link.target} isInternal`)
    assert.ok(link.linkText && link.contextSentence.includes(link.linkText), `${link.source} -> ${link.target}: the sentence contains the link text`)
    const id = `${link.source} -> ${link.target}`
    assert.ok(!seen.has(id), `${id} twice`)
    seen.add(id)
  }
  // Each page except the start was found through a link
  for (const page of pages.slice(1)) {
    assert.ok(links.some(link => link.target === page.url), `nothing links to ${page.url}`)
  }
})

test('it has a case of everything the graph has to show', () => {
  const statuses = new Set(pages.map(page => page.fetchStatus))
  for (const status of Object.values(FETCH_STATUS)) assert.ok(statuses.has(status), `no ${status} page`)

  assert.ok(pages.some(page => wasFetched(page) && page.date === null), 'a page that loaded but has no date')
  assert.ok(new Set(pages.map(page => page.dateSource).filter(Boolean)).size >= 2, 'dates from different sources')
  assert.ok(links.some(link => pages.find(page => page.url === link.source).depth === 1 && pages.find(page => page.url === link.target).depth === 1), 'a depth-1 page linking another depth-1 page')
  const linkedTo = links.map(link => link.target)
  assert.ok(linkedTo.some((url, index) => linkedTo.indexOf(url) !== index), 'a page two others link to')
  assert.ok(links.some(link => link.isInternal) && links.some(link => !link.isInternal), 'links within a site and across sites')
})

test('it only uses made-up addresses (.example), apart from the social post that shows a site out of scope', () => {
  for (const page of pages) {
    const host = new URL(page.url).hostname
    if (page.fetchStatus === FETCH_STATUS.OUT_OF_SCOPE && host === 'x.com') continue
    assert.ok(host.endsWith('.example'), page.url)
  }
})

test('the graph model reads it: every page a node, every link an edge, a date range from 2019 to 2026', () => {
  const graph = toGraph(data)
  assert.equal(graph.nodes.length, pages.length)
  assert.equal(graph.edges.length, links.length)
  const [oldest, newest] = dateExtent(graph.nodes)
  assert.equal(oldest.getUTCFullYear(), 2019)
  assert.equal(newest.getUTCFullYear(), 2026)
})
