import { dateExtent, earliestFound } from './graphModel.js'

/*************************************************************
Layout
Works out where everything in the graph goes: each page's x and y,
the ends of each arrow, the date axis and the "date unknown" row.
Nothing is drawn here (that's draw.js), so it's tested on its own.

D3 is passed in rather than imported: the browser loads it as one
script that sets a global d3 (/vendor/d3.min.js), while the tests
import the same version from npm. The same idea as the crawler
taking getHtml.

The rules:
  - Left to right is time, oldest on the left. A dated page's x is
    exactly its date, never nudged, so position always means date.
  - The date scale is logarithmic in "time before the newest page"
    (dateScale): sources are usually days old with a few years old,
    and on a plain timeline the recent ones would all land in the
    same few pixels.
  - Pages with no date go in a row of their own below the axis,
    where left and right mean nothing. Each starts under the page that
    links to it, and the link force keeps it near there, so its arrow
    stays short.
  - Up and down mean nothing either: d3-force spreads the pages so
    they don't overlap, and keeps linked pages near each other.
  - The earliest-found page (or pages, on a tie: earliestFound) gets
    a ring and an "earliest found" tag above it, so it keeps more
    room around it, and never sits so high that the tag is cut off.
*************************************************************/

export const DAY_MS = 24 * 60 * 60 * 1000

// The drawing's own coordinates. The SVG scales them to the window (viewBox).
export const SIZE = Object.freeze({
  width: 1000,
  marginX: 90, //     room for the labels under the pages at both ends
  datedTop: 30, //    dated pages go between datedTop and datedBottom
  datedBottom: 290,
  axisY: 330,
  laneGap: 50, //     between the axis and the "date unknown" row
  laneHeight: 160,
  bottomMargin: 20,
  topMargin: 20 //     kept above the highest page when the drawing is cropped (the "date unknown" row stays whole)
})

export const NODE_RADIUS = 8
export const START_RADIUS = 12
// How far apart page centers stay: the circle plus room for its label underneath
export const LABEL_ROOM = 16
// In the "date unknown" row, where left and right mean nothing, pages keep further
// apart, so their labels sit side by side instead of on top of each other
export const UNDATED_ROOM = 56
// The top of the "date unknown" row holds its label ("No date found..."); pages stay below it
export const LANE_LABEL_ROOM = 28
// Above an earliest-found page: its ring, then the "earliest found" tag (10px text).
// Room enough for the start page too, whose ring goes outside its start ring
export const TAG_ROOM = 26
// Half the tag's width: "earliest found" is about 75 wide at 10px
export const TAG_HALF_WIDTH = 40

/*************************************************************
earliestRingRadius(node)
Functionality: The radius of the ring marking an earliest-found
  page: just outside its circle, or outside the start ring (5 out
  from the circle) when the start page is itself the earliest. The
  tag sits 5 above it. Here so draw.js and the tests agree on it.
*************************************************************/
export function earliestRingRadius (node) {
  return node.r + (node.isStart ? 9 : 4)
}

// Where the axis may put ticks, in days before the newest page.
// Each is labeled with the calendar date it stands for, not the offset.
export const TICK_OFFSETS_DAYS = [0, 1, 7, 30, 182, 365, 2 * 365, 5 * 365, 10 * 365, 20 * 365]
// Ticks closer together than this (in the drawing's units) would have overlapping labels
export const MIN_TICK_GAP = 85

const TICKS = 300 // how many steps the forces run before the layout is used

/*************************************************************
dateScale(d3, extent, [left, right])
Functionality: Turns a date into an x position. Distance from the
  right edge grows with the logarithm of how long before the newest
  date it is, so a day, a week, a month and a year each get room.
  d3.scaleSymlog is log(1 + days): 0 days is the right edge, 1 day is
  already noticeably left of it, and 10 years isn't ten times further
  than 1 year.

IN:  extent - [oldest, newest] Dates (dateExtent)
OUT: { x(date), anchor, maxAgeDays }
       anchor     - the newest date, at the right edge
       maxAgeDays - how far before it the oldest date is, at the left
*************************************************************/
export function dateScale (d3, [oldest, newest], [left, right]) {
  const maxAgeDays = (newest - oldest) / DAY_MS
  const scale = d3.scaleSymlog().constant(1).domain([maxAgeDays, 0]).range([left, right])
  return {
    x: date => scale((newest - date) / DAY_MS),
    anchor: newest,
    maxAgeDays
  }
}

/*************************************************************
axisTicks(scale)
Functionality: The axis's ticks: both ends (the newest and oldest
  dates), then any of TICK_OFFSETS_DAYS that fit between them without
  crowding a tick already kept (MIN_TICK_GAP).

OUT: [{ x, date, label }] from left to right
*************************************************************/
export function axisTicks ({ x, anchor, maxAgeDays }) {
  const tickAt = offsetDays => {
    const date = new Date(anchor.getTime() - offsetDays * DAY_MS)
    return { x: x(date), date, label: tickLabel(date, offsetDays) }
  }

  const kept = [tickAt(0), tickAt(maxAgeDays)]
  for (const offset of TICK_OFFSETS_DAYS) {
    if (offset <= 0 || offset >= maxAgeDays) continue
    const tick = tickAt(offset)
    if (kept.every(other => Math.abs(other.x - tick.x) >= MIN_TICK_GAP)) kept.push(tick)
  }
  // Two ends at the same place (a single date) are one tick
  const unique = kept.filter((tick, index) => kept.findIndex(other => Math.abs(other.x - tick.x) < 1) === index)
  return unique.sort((a, b) => a.x - b.x)
}

/*************************************************************
tickLabel(date, offsetDays)
Functionality: A tick's label, as precise as its distance from the
  newest date needs: "5 Oct 2026" within two months of it, "Apr 2026"
  within two years, "2021" further back. In UTC, as dates are stored.
*************************************************************/
export function tickLabel (date, offsetDays) {
  const options = offsetDays < 60
    ? { day: 'numeric', month: 'short', year: 'numeric' }
    : offsetDays < 2 * 365 ? { month: 'short', year: 'numeric' } : { year: 'numeric' }
  return date.toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' })
}

/*************************************************************
computeLayout(graph, { d3 })
Functionality: Positions for everything in the graph (from toGraph).
  The forces run a fixed number of steps before anything is drawn,
  and d3-force's randomness has a fixed seed, so the same graph
  always gets the same layout.

IN:  graph - { nodes, edges } from toGraph
     d3    - the D3 library
OUT: {
       width, height        - the drawing's size
       top                  - where the drawing starts: the forces keep
                              pages near the middle, so the empty space
                              above the highest page is cropped. The
                              viewBox is 0, top, width, height - top
       nodes                - copies of the nodes, plus x, y, r, and
                              earliest: true for the earliest found
                              (earliestFound), false for the rest
       edges                - copies of the edges, plus x1, y1, x2, y2:
                              the arrow's ends, at the circles' edges
       axis                 - { y, left, right, ticks } or null when no
                              page has a date
       lane                 - { top, bottom, y } for the "date unknown"
                              row, or null when every page has a date
     }
*************************************************************/
export function computeLayout ({ nodes, edges }, { d3 }) {
  const left = SIZE.marginX
  const right = SIZE.width - SIZE.marginX
  const extent = dateExtent(nodes)
  const hasUndated = nodes.some(node => !node.date)

  // With no dated pages there's no axis, and the row of undated pages moves up
  const axis = extent ? { y: SIZE.axisY, left, right, ticks: [] } : null
  const laneTop = axis ? SIZE.axisY + SIZE.laneGap : SIZE.datedTop
  const lane = hasUndated ? { top: laneTop, bottom: laneTop + SIZE.laneHeight, y: laneTop + SIZE.laneHeight / 2 } : null
  const height = (lane ? lane.bottom : SIZE.axisY + 30) + SIZE.bottomMargin

  const scale = extent ? dateScale(d3, extent, [left, right]) : null
  if (axis) axis.ticks = axisTicks(scale)

  // Copies, so the graph passed in is left as it was. d3-force writes x, y,
  // vx, vy and index onto the objects it's given.
  const earliestIds = earliestFound(nodes)?.ids ?? new Set()
  const placed = nodes.map(node => ({ ...node, r: node.isStart ? START_RADIUS : NODE_RADIUS, earliest: earliestIds.has(node.id) }))
  const byId = new Map(placed.map(node => [node.id, node]))
  const datedMiddle = (SIZE.datedTop + SIZE.datedBottom) / 2

  placed.forEach((node, index) => {
    if (node.date) {
      node.fx = scale.x(node.date) // fixed: x is the date, nothing moves it
      node.x = node.fx
      node.y = datedMiddle + (index % 2 === 0 ? -1 : 1) * index * 3 // a start a little apart, so forces have a direction
    } else {
      node.x = towardLinkers(node, edges, byId, (left + right) / 2)
      node.y = lane.y + (index % 2 === 0 ? -1 : 1) * 3
    }
  })

  const simulation = d3.forceSimulation(placed)
    .force('link', d3.forceLink(edges.map(edge => ({ source: edge.source, target: edge.target }))).id(node => node.id).distance(80).strength(0.05))
    .force('charge', d3.forceManyBody().strength(-40))
    .force('collide', d3.forceCollide(node => node.r + (node.date ? LABEL_ROOM : UNDATED_ROOM) + (node.earliest ? TAG_ROOM : 0)))
    .force('y', d3.forceY(node => node.date ? datedMiddle : lane.y).strength(0.06))
    .stop()

  for (let step = 0; step < TICKS; step++) {
    simulation.tick()
    for (const node of placed) keepInside(node, verticalRoom(node, lane), [left, right])
  }

  const finalNodes = placed.map(({ vx, vy, index, fx, ...node }) => node)
  const finalById = new Map(finalNodes.map(node => [node.id, node]))
  const finalEdges = edges.map(edge => ({ ...edge, ...arrowEnds(finalById.get(edge.source), finalById.get(edge.target)) }))

  // topMargin also covers the start page's ring (5 more than its circle), and an
  // earliest-found page's tag is above that. The "date unknown" row is kept
  // whole: a single page sits in its middle, and cropping just above that page
  // would cut off the row's label
  const highest = Math.min(...finalNodes.map(node => node.y - node.r - (node.earliest ? TAG_ROOM : 0) - SIZE.topMargin), lane ? lane.top - 10 : Infinity)
  const top = Math.max(0, highest)

  return { width: SIZE.width, height, top, nodes: finalNodes, edges: finalEdges, axis, lane }
}

// Where an undated page starts: under the dated pages that link to it (their
// average x, where they're fixed), or at fallback when none of them has a date
function towardLinkers (node, edges, byId, fallback) {
  const linkers = edges
    .filter(edge => edge.target === node.id)
    .map(edge => byId.get(edge.source))
    .filter(source => source.fx !== undefined)
  if (linkers.length === 0) return fallback
  return linkers.reduce((sum, source) => sum + source.fx, 0) / linkers.length
}

// How high and how low a page may go: dated pages above the axis (an earliest-found
// one low enough that its tag stays in the drawing), undated ones in their row
// (below its label, with room for their own label at the bottom)
function verticalRoom (node, lane) {
  if (node.date) return [SIZE.datedTop + (node.earliest ? TAG_ROOM : 0), SIZE.datedBottom]
  return [lane.top + LANE_LABEL_ROOM + node.r, lane.bottom - node.r - LABEL_ROOM]
}

// Holds a page inside its area: dated pages above the axis, undated ones in their row
function keepInside (node, [top, bottom], [left, right]) {
  node.y = Math.min(bottom, Math.max(top, node.y))
  if (node.fx === undefined) node.x = Math.min(right, Math.max(left, node.x))
}

/*************************************************************
arrowEnds(source, target)
Functionality: Where an arrow from source to target starts and ends:
  on the edge of each circle rather than its center, so the arrowhead
  at the end sits against the target page instead of under it.

IN:  source, target - { x, y, r }
OUT: { x1, y1, x2, y2 }; when the circles touch or overlap there's no
     room for an arrow, and both ends are the midpoint between them
*************************************************************/
export function arrowEnds (source, target) {
  const dx = target.x - source.x
  const dy = target.y - source.y
  const distance = Math.hypot(dx, dy)
  if (distance <= source.r + target.r) {
    const middle = { x: (source.x + target.x) / 2, y: (source.y + target.y) / 2 }
    return { x1: middle.x, y1: middle.y, x2: middle.x, y2: middle.y }
  }
  const ux = dx / distance
  const uy = dy / distance
  return {
    x1: source.x + ux * source.r,
    y1: source.y + uy * source.r,
    x2: target.x - ux * target.r,
    y2: target.y - uy * target.r
  }
}
