import { formatDate } from './graphModel.js'

/*************************************************************
Drawing
Draws a layout (from layout.js) as SVG: the date axis, the "date
unknown" row, an arrow per link and a circle per page. Every position
comes from the layout; this file only decides how things look, and
the colours are in style.css.

D3 is passed in, as for the layout. Here it's only d3.select and its
join: for each item in an array, one element, with its attributes set
from the item.
*************************************************************/

const LABEL_MAX = 22 // characters of a page's label shown under it

/*************************************************************
drawGraph(svgElement, layout, { d3 })
Functionality: Replaces whatever svgElement holds with the drawing.
  The drawing keeps its own coordinates (layout.width x layout.height,
  cropped from layout.top) and the viewBox scales them to the
  element's size.
*************************************************************/
export function drawGraph (svgElement, layout, { d3 }) {
  const svg = d3.select(svgElement)
  svg.selectAll('*').remove()
  svg
    .attr('viewBox', `0 ${layout.top} ${layout.width} ${layout.height - layout.top}`)
    .attr('preserveAspectRatio', 'xMidYMid meet')
    .attr('aria-label', `Graph of ${layout.nodes.length} pages and the ${layout.edges.length} links between them, older pages to the left`)

  // The arrowhead, drawn at the end of every link line. refX puts its tip
  // at the end of the line, which layout.js stops at the target's edge.
  svg.append('defs').append('marker')
    .attr('id', 'arrowhead')
    .attr('viewBox', '0 -5 10 10')
    .attr('refX', 10)
    .attr('markerWidth', 7)
    .attr('markerHeight', 7)
    .attr('orient', 'auto')
    .append('path')
    .attr('class', 'arrowhead')
    .attr('d', 'M0,-5L10,0L0,5Z')

  if (layout.lane) drawLane(svg, layout)
  if (layout.axis) drawAxis(svg, layout.axis)

  svg.append('g').attr('class', 'links')
    .selectAll('line')
    .data(layout.edges)
    .join('line')
    .attr('class', 'link')
    .attr('x1', edge => edge.x1)
    .attr('y1', edge => edge.y1)
    .attr('x2', edge => edge.x2)
    .attr('y2', edge => edge.y2)
    .attr('marker-end', 'url(#arrowhead)')

  const pages = svg.append('g').attr('class', 'pages')
    .selectAll('g')
    .data(layout.nodes)
    .join('g')
    .attr('class', node => ['page', node.reached ? 'reached' : 'unreached', node.isStart ? 'start' : ''].join(' ').trim())
    .attr('transform', node => `translate(${node.x},${node.y})`)

  // The start page gets a ring around its circle
  pages.filter(node => node.isStart)
    .append('circle')
    .attr('class', 'start-ring')
    .attr('r', node => node.r + 5)

  pages.append('circle')
    .attr('class', 'dot')
    .attr('r', node => node.r)

  pages.append('text')
    .attr('class', 'page-label')
    .attr('y', node => node.r + 13)
    .attr('text-anchor', 'middle')
    .text(node => shorten(node.site, LABEL_MAX))

  // Hovering a page shows this, as the browser's own tooltip
  pages.append('title').text(tooltip)
}

function drawAxis (svg, axis) {
  const group = svg.append('g').attr('class', 'axis')
  group.append('line')
    .attr('class', 'axis-line')
    .attr('x1', axis.left - 20)
    .attr('x2', axis.right + 20)
    .attr('y1', axis.y)
    .attr('y2', axis.y)

  const ticks = group.selectAll('g').data(axis.ticks).join('g')
    .attr('transform', tick => `translate(${tick.x},${axis.y})`)
  ticks.append('line').attr('class', 'axis-tick').attr('y2', 6)
  ticks.append('text')
    .attr('class', 'axis-label')
    .attr('y', 20)
    .attr('text-anchor', 'middle')
    .text(tick => tick.label)
}

function drawLane (svg, { lane, width }) {
  const group = svg.append('g').attr('class', 'lane')
  group.append('rect')
    .attr('class', 'lane-background')
    .attr('x', 10)
    .attr('y', lane.top)
    .attr('width', width - 20)
    .attr('height', lane.bottom - lane.top)
    .attr('rx', 8)
  group.append('text')
    .attr('class', 'lane-label')
    .attr('x', 22)
    .attr('y', lane.top + 18)
    .text('No date found (left and right mean nothing in this row)')
}

// What hovering a page shows: its title, site, date and where the date came
// from, why it couldn't be used if it couldn't, and its address
function tooltip (node) {
  const lines = [
    node.title ?? 'No title found',
    node.site,
    node.date ? `${formatDate(node.date)} (from ${node.dateSource})` : 'Date unknown'
  ]
  if (!node.reached) lines.push(`Couldn't be used: ${node.error}`)
  lines.push(node.url)
  return lines.join('\n')
}

// "The Exampleton Ledger" -> "The Exampleton Ledg…" when longer than max
function shorten (text, max) {
  return text.length <= max ? text : text.slice(0, max - 1) + '…'
}
