import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as d3 from 'd3'
import { toGraph, dateExtent } from '../../public/graph/graphModel.js'
import {
  computeLayout, dateScale, axisTicks, tickLabel, arrowEnds,
  SIZE, DAY_MS, MIN_TICK_GAP, NODE_RADIUS, START_RADIUS, LANE_LABEL_ROOM
} from '../../public/graph/layout.js'
import { createPage, FETCH_STATUS } from '../../src/models/page.js'
import { createLink } from '../../src/models/link.js'

// The layout takes D3 as a parameter: the browser passes its global d3, and these
// tests pass the same version imported from npm.

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'demo', 'fake-investigation.json')
const fakeGraph = () => toGraph(JSON.parse(fs.readFileSync(FAKE, 'utf8')))

const LEFT = SIZE.marginX
const RIGHT = SIZE.width - SIZE.marginX

// A page for a small made-up graph: dated if date is given
const page = (name, date = null, depth = 1, fetchStatus = FETCH_STATUS.OK) =>
  createPage({ url: `https://${name}.example/`, depth, fetchStatus, metadata: date ? { title: name, date, dateSource: 'schema:datePublished' } : { title: name } })
const link = (from, to) => createLink(`https://${from}.example/`, `https://${to}.example/`, 'text', 'text', false)
const graphOf = (pages, links = []) => toGraph({ pages, links })

test('dateScale: the newest date is at the right edge, the oldest at the left, and older is always further left', () => {
  const extent = [new Date('2019-05-02T00:00:00Z'), new Date('2026-10-12T00:00:00Z')]
  const { x } = dateScale(d3, extent, [LEFT, RIGHT])
  assert.equal(x(extent[1]), RIGHT)
  assert.equal(x(extent[0]), LEFT)

  const dates = ['2019-06-01', '2021-01-01', '2024-03-14', '2026-01-01', '2026-10-01', '2026-10-11'].map(text => new Date(text + 'T00:00:00Z'))
  for (let i = 1; i < dates.length; i++) assert.ok(x(dates[i - 1]) < x(dates[i]), dates[i].toISOString())
})

test('dateScale is logarithmic: the last day before the newest page gets more room than a whole year five years back', () => {
  const newest = new Date('2026-10-12T00:00:00Z')
  const { x } = dateScale(d3, [new Date('2016-10-12T00:00:00Z'), newest], [LEFT, RIGHT])
  const daysBefore = days => new Date(newest - days * DAY_MS)
  const lastDay = x(daysBefore(0)) - x(daysBefore(1))
  const yearFiveYearsBack = x(daysBefore(5 * 365)) - x(daysBefore(6 * 365))
  assert.ok(lastDay > yearFiveYearsBack, `${lastDay} > ${yearFiveYearsBack}`)
})

test('axisTicks: both ends are ticks, every tick is inside the axis, in order and far enough apart to read', () => {
  const extent = [new Date('2019-05-02T12:00:00Z'), new Date('2026-10-12T14:30:00Z')]
  const ticks = axisTicks(dateScale(d3, extent, [LEFT, RIGHT]))

  assert.equal(ticks[0].x, LEFT)
  assert.equal(ticks[0].label, '2019')
  assert.equal(ticks.at(-1).x, RIGHT)
  assert.equal(ticks.at(-1).label, '12 Oct 2026')
  assert.ok(ticks.length > 3, 'ticks between the ends too')
  for (let i = 1; i < ticks.length; i++) {
    assert.ok(ticks[i].x - ticks[i - 1].x >= MIN_TICK_GAP, `${ticks[i - 1].label} and ${ticks[i].label} too close`)
  }
  for (const tick of ticks) assert.ok(tick.date >= extent[0] && tick.date <= extent[1], tick.label)
})

test('axisTicks for a range of a few days has only day ticks, and two ends at one place are one tick', () => {
  const short = axisTicks(dateScale(d3, [new Date('2026-10-08T00:00:00Z'), new Date('2026-10-12T00:00:00Z')], [LEFT, RIGHT]))
  assert.deepEqual(short.map(tick => tick.label), ['8 Oct 2026', '11 Oct 2026', '12 Oct 2026'])

  const point = new Date('2026-10-12T00:00:00Z')
  const scale = { x: () => 500, anchor: point, maxAgeDays: 0 }
  assert.equal(axisTicks(scale).length, 1)
})

test('tickLabel is as precise as the distance needs: a day, then a month, then a year, in UTC', () => {
  const late = new Date('2026-10-12T23:30:00Z') // still the 12th in UTC, whatever zone the test runs in
  assert.equal(tickLabel(late, 0), '12 Oct 2026')
  assert.equal(tickLabel(late, 59), '12 Oct 2026')
  assert.equal(tickLabel(late, 60), 'Oct 2026')
  assert.equal(tickLabel(late, 729), 'Oct 2026')
  assert.equal(tickLabel(late, 730), '2026')
  // Just after midnight UTC is still the evening before in the Americas
  assert.equal(tickLabel(new Date('2026-10-12T00:10:00Z'), 0), '12 Oct 2026')
})

test('every dated page sits exactly at its date, above the axis; older pages are further left', () => {
  const graph = fakeGraph()
  const layout = computeLayout(graph, { d3 })
  const { x } = dateScale(d3, dateExtent(graph.nodes), [LEFT, RIGHT])

  const dated = layout.nodes.filter(node => node.date)
  assert.equal(dated.length, 7)
  for (const node of dated) {
    assert.equal(node.x, x(node.date), node.id)
    assert.ok(node.y >= SIZE.datedTop && node.y <= SIZE.datedBottom, `${node.id} y ${node.y}`)
    assert.ok(node.y < layout.axis.y, node.id)
  }
  const byDate = [...dated].sort((a, b) => a.date - b.date)
  for (let i = 1; i < byDate.length; i++) assert.ok(byDate[i - 1].x <= byDate[i].x, byDate[i].id)
})

test('every page without a date is in the "date unknown" row, below the axis, inside the drawing', () => {
  const layout = computeLayout(fakeGraph(), { d3 })
  const undated = layout.nodes.filter(node => !node.date)
  assert.equal(undated.length, 9)
  assert.ok(layout.lane.top > layout.axis.y)
  for (const node of undated) {
    // Below the row's label ("No date found..."), which sits in its top LANE_LABEL_ROOM
    assert.ok(node.y - node.r >= layout.lane.top + LANE_LABEL_ROOM && node.y + node.r <= layout.lane.bottom, `${node.id} y ${node.y}`)
    assert.ok(node.x >= LEFT && node.x <= RIGHT, `${node.id} x ${node.x}`)
  }
})

test('no two pages overlap', () => {
  const { nodes } = computeLayout(fakeGraph(), { d3 })
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const distance = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y)
      assert.ok(distance >= nodes[i].r + nodes[j].r, `${nodes[i].id} and ${nodes[j].id} overlap`)
    }
  }
})

test('the start page is bigger; every page keeps its fields and gains only x, y and r', () => {
  const graph = fakeGraph()
  const layout = computeLayout(graph, { d3 })
  assert.equal(layout.nodes.find(node => node.isStart).r, START_RADIUS)
  assert.ok(layout.nodes.filter(node => !node.isStart).every(node => node.r === NODE_RADIUS))
  for (const [index, node] of layout.nodes.entries()) {
    assert.deepEqual(Object.keys(node).sort(), [...Object.keys(graph.nodes[index]), 'x', 'y', 'r'].sort(), node.id)
  }
})

test('the same graph always gets the same layout, and the graph passed in isn\'t changed', () => {
  const graph = fakeGraph()
  const before = structuredClone(graph)
  const first = computeLayout(graph, { d3 })
  assert.deepEqual(graph, before)
  assert.deepEqual(computeLayout(graph, { d3 }), first)
})

test('each arrow starts at its source\'s edge and ends at its target\'s edge', () => {
  const layout = computeLayout(fakeGraph(), { d3 })
  const byId = new Map(layout.nodes.map(node => [node.id, node]))
  assert.equal(layout.edges.length, 17)
  for (const edge of layout.edges) {
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    assert.ok(Math.abs(Math.hypot(edge.x1 - source.x, edge.y1 - source.y) - source.r) < 1e-9, edge.id)
    assert.ok(Math.abs(Math.hypot(edge.x2 - target.x, edge.y2 - target.y) - target.r) < 1e-9, edge.id)
  }
})

test('an undated page sits toward the page that links to it', () => {
  const graph = graphOf([
    page('start', '2026-10-12T00:00:00Z', 0),
    page('old', '2019-01-01T00:00:00Z'),
    page('fromold', null, 2),
    page('fromnew', null)
  ], [link('start', 'old'), link('start', 'fromnew'), link('old', 'fromold')])
  const layout = computeLayout(graph, { d3 })
  const at = name => layout.nodes.find(node => node.id === `https://${name}.example/`)
  assert.ok(at('fromold').x < at('fromnew').x, `${at('fromold').x} < ${at('fromnew').x}`)
  assert.ok(Math.abs(at('fromold').x - at('old').x) < 60, `fromold at ${at('fromold').x}, under old at ${at('old').x}`)
  assert.ok(Math.abs(at('fromnew').x - at('start').x) < 60, `fromnew at ${at('fromnew').x}, under start at ${at('start').x}`)
})

test('undated pages crowded under one linker spread along the row, but stay on its side', () => {
  const crowd = ['a', 'b', 'c', 'd', 'e', 'f']
  const graph = graphOf(
    [page('start', '2026-10-12T00:00:00Z', 0), page('old', '2019-01-01T00:00:00Z'), ...crowd.map(name => page(name))],
    [link('start', 'old'), ...crowd.map(name => link('start', name))]
  )
  const crowded = computeLayout(graph, { d3 }).nodes.filter(node => !node.date)
  assert.equal(crowded.length, 6)
  for (const node of crowded) assert.ok(node.x > (LEFT + RIGHT) / 2, `${node.id} at ${node.x}, linked from the right edge`)
})

test('many pages on the same date stay above the axis, inside their area', () => {
  const sameDay = Array.from({ length: 20 }, (_, index) => page(`p${index}`, '2026-10-11T00:00:00Z'))
  const graph = graphOf([page('start', '2026-10-12T00:00:00Z', 0), ...sameDay], sameDay.map((_, index) => link('start', `p${index}`)))
  for (const node of computeLayout(graph, { d3 }).nodes) {
    assert.ok(node.y >= SIZE.datedTop && node.y <= SIZE.datedBottom, `${node.id} y ${node.y}`)
  }
})

test('the drawing is cropped above the highest page and the start page\'s ring, never below them', () => {
  const layout = computeLayout(fakeGraph(), { d3 })
  assert.ok(layout.top > 0, 'the forces leave room above, and it\'s cropped')
  // Some space above every page (10 or more), so nothing is drawn right at the top edge;
  // that also clears the start page's ring, 5 outside its circle
  for (const node of layout.nodes) assert.ok(layout.top <= node.y - node.r - 10, node.id)
  assert.ok(layout.top <= layout.lane.top)
  assert.ok(layout.top < layout.height)

  const undatedOnly = computeLayout(graphOf([page('start', null, 0)]), { d3 })
  assert.ok(undatedOnly.top <= undatedOnly.lane.top, 'the row\'s top edge and label stay in view')
})

test('with no dates there\'s no axis, just the row; with every page dated there\'s no row', () => {
  const undated = computeLayout(graphOf([page('start', null, 0), page('other'), page('failed', null, 1, FETCH_STATUS.FAILED)], [link('start', 'other'), link('start', 'failed')]), { d3 })
  assert.equal(undated.axis, null)
  assert.ok(undated.lane)
  assert.equal(undated.lane.top, SIZE.datedTop)
  assert.ok(undated.nodes.every(node => node.y >= undated.lane.top && node.y <= undated.lane.bottom))

  const dated = computeLayout(graphOf([page('start', '2026-10-12T00:00:00Z', 0), page('other', '2026-01-01T00:00:00Z')], [link('start', 'other')]), { d3 })
  assert.equal(dated.lane, null)
  assert.equal(dated.height, SIZE.axisY + 30 + SIZE.bottomMargin)
})

test('a single dated page sits inside the axis, which spans a day each side of it', () => {
  const layout = computeLayout(graphOf([page('start', '2026-10-12T00:00:00Z', 0)]), { d3 })
  const [node] = layout.nodes
  assert.ok(node.x > LEFT && node.x < RIGHT, `x ${node.x}`)
  assert.equal(layout.axis.ticks[0].label, '11 Oct 2026')
  assert.equal(layout.axis.ticks.at(-1).label, '13 Oct 2026')
})

test('arrowEnds stops each end at the circle\'s edge, or gives a point when the circles touch', () => {
  assert.deepEqual(arrowEnds({ x: 0, y: 0, r: 8 }, { x: 100, y: 0, r: 12 }), { x1: 8, y1: 0, x2: 88, y2: 0 })
  assert.deepEqual(arrowEnds({ x: 0, y: 0, r: 5 }, { x: 0, y: -50, r: 5 }), { x1: 0, y1: -5, x2: 0, y2: -45 })
  assert.deepEqual(arrowEnds({ x: 0, y: 0, r: 8 }, { x: 10, y: 0, r: 8 }), { x1: 5, y1: 0, x2: 5, y2: 0 })
})
