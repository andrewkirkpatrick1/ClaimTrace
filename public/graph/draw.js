import { formatDate, pageLabel } from './graphModel.js'
import { LANE_LABEL_ROOM, earliestRingRadius } from './layout.js'
import { selectionScope } from './details.js'
import { ZOOM_LIMITS, shouldZoom } from './zoom.js'

/*************************************************************
Drawing
Draws a layout (from layout.js) as SVG: the date axis, the "date
unknown" row, an arrow per link and a circle per page (the earliest
found with a ring and an "earliest found" tag), and makes it
zoomable and clickable. Every position comes from the layout; this
file decides how things look and what clicking does, and the colours
are in style.css.

D3 is passed in, as for the layout. Here it's d3.select and its join
(for each item in an array, one element, with its attributes set from
the item) and d3.zoom.
*************************************************************/

const LABEL_MAX = 22 // characters of a page's label shown under it

/*************************************************************
drawGraph(svgElement, layout, { d3, onSelect, labelMode })
Functionality: Replaces whatever svgElement holds with the drawing.
  The drawing keeps its own coordinates (layout.width x layout.height,
  cropped from layout.top) and the viewBox scales them to the
  element's size. Everything is inside one group, the viewport, which
  zooming moves and scales.

  Clicking (or Enter / Space on a focused page) calls onSelect with
  what was chosen: { type: 'page', id }, { type: 'link', id }, or null
  for the background, and how: 'pointer' (a click or tap) or
  'keyboard'. app.js moves focus for a keyboard selection only.
  drawGraph doesn't keep the selection itself: app.js does, and calls
  showSelection to show it.

IN:  onSelect  - (selection, how) => void
     labelMode - what's written under each page: 'site' (the default)
                 or 'title' (LABEL_MODES in graphModel.js)
OUT: {
       showSelection(selection) - highlights it, dims the rest
       setLabels(mode)          - writes the labels again for another
                                  mode; nothing moves, since a label is
                                  cut to the same length either way
       focusPage(id)            - gives that page keyboard focus
       zoomBy(factor)           - zooms around the middle (the buttons)
       resetZoom()              - back to the whole graph
     }
*************************************************************/
export function drawGraph (svgElement, layout, { d3, onSelect = () => {}, labelMode = 'site' }) {
  const svg = d3.select(svgElement)
  svg.selectAll('*').remove()
  // The element is reused for every drawing: a selection in the last one mustn't
  // leave this one faded (removing what's inside doesn't touch the element's own class)
  svg.classed('has-selection', false)
  svg
    .attr('viewBox', `0 ${layout.top} ${layout.width} ${layout.height - layout.top}`)
    .attr('preserveAspectRatio', 'xMidYMid meet')
    .attr('aria-label', `Graph of ${layout.nodes.length} pages and the ${layout.edges.length} links between them, older pages to the left`)

  const defs = svg.append('defs')
  addArrowhead(defs, 'arrowhead', 'arrowhead')
  addArrowhead(defs, 'arrowhead-selected', 'arrowhead selected')

  const viewport = svg.append('g').attr('class', 'viewport')
  if (layout.lane) drawLane(viewport, layout)
  if (layout.axis) drawAxis(viewport, layout.axis)

  // Each link: the visible line, and on top a wide invisible one that takes
  // the clicks, since a 1.5-unit line is hard to hit
  const links = viewport.append('g').attr('class', 'links')
    .selectAll('g')
    .data(layout.edges)
    .join('g')
    .attr('class', 'link-group')
  for (const className of ['link', 'link-hit']) {
    links.append('line')
      .attr('class', className)
      .attr('x1', edge => edge.x1)
      .attr('y1', edge => edge.y1)
      .attr('x2', edge => edge.x2)
      .attr('y2', edge => edge.y2)
  }
  links.select('.link').attr('marker-end', 'url(#arrowhead)')
  links.on('click', (event, edge) => {
    event.stopPropagation() // or the background's click would clear it again
    onSelect({ type: 'link', id: edge.id }, 'pointer')
  })

  const pages = viewport.append('g').attr('class', 'pages')
    .selectAll('g')
    .data(layout.nodes)
    .join('g')
    .attr('class', node => ['page', node.reached ? 'reached' : 'unreached', node.isStart ? 'start' : '', node.earliest ? 'earliest' : ''].join(' ').trim())
    .attr('transform', node => `translate(${node.x},${node.y})`)
    // Reachable with Tab and announced as a button, so it works without a mouse
    .attr('tabindex', 0)
    .attr('role', 'button')
    .attr('aria-pressed', 'false')
    .attr('aria-label', node => `${node.label}, ${node.date ? formatDate(node.date) : 'date unknown'}${node.earliest ? ', earliest found' : ''}`)
    .on('click', (event, node) => {
      event.stopPropagation()
      onSelect({ type: 'page', id: node.id }, 'pointer')
    })
    .on('keydown', (event, node) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault() // Space would otherwise scroll the page
      onSelect({ type: 'page', id: node.id }, 'keyboard')
    })

  // The start page gets a ring around its circle
  pages.filter(node => node.isStart)
    .append('circle')
    .attr('class', 'start-ring')
    .attr('r', node => node.r + 5)

  pages.append('circle')
    .attr('class', 'dot')
    .attr('r', node => node.r)

  // The earliest found (several on a tie): a ring, and the words above it, so
  // the meaning never rests on a colour alone. Never "origin": the tooltip and
  // the panel say what it does and doesn't mean
  const earliest = pages.filter(node => node.earliest)
  earliest.append('circle')
    .attr('class', 'earliest-ring')
    .attr('r', earliestRingRadius)
  earliest.append('text')
    .attr('class', 'earliest-tag')
    .attr('y', node => -(earliestRingRadius(node) + 5))
    .attr('text-anchor', 'middle')
    .text('earliest found')

  pages.append('text')
    .attr('class', 'page-label')
    .attr('y', node => node.r + 13)
    .attr('text-anchor', 'middle')
    .text(node => labelText(node, labelMode))

  // Hovering a page shows this, as the browser's own tooltip
  pages.append('title').text(tooltip)

  // Clicking anywhere else clears the selection. d3.zoom swallows the click
  // that ends a drag, so moving the graph around doesn't clear it.
  svg.on('click', () => onSelect(null, 'pointer'))

  // Zooming: drag to pan, pinch or Ctrl/Cmd + wheel to zoom (shouldZoom),
  // never past the drawing's edges. Double-click would zoom by default;
  // it's turned off, because clicking selects.
  const bounds = [[0, layout.top], [layout.width, layout.height]]
  const zoom = d3.zoom()
    .filter(shouldZoom)
    .scaleExtent([ZOOM_LIMITS.min, ZOOM_LIMITS.max])
    .extent(bounds)
    .translateExtent(bounds)
    .on('zoom', event => viewport.attr('transform', event.transform))
  svg.call(zoom).on('dblclick.zoom', null)

  return {
    showSelection (selection) {
      const scope = selectionScope(layout.edges, selection)
      const isSelected = node => selection?.type === 'page' && selection.id === node.id
      svg.classed('has-selection', Boolean(selection))
      pages
        .classed('selected', isSelected)
        .classed('related', node => scope.pages.has(node.id))
        .attr('aria-pressed', node => String(isSelected(node)))
      links.classed('selected', edge => scope.links.has(edge.id))
      links.select('.link').attr('marker-end', edge => scope.links.has(edge.id) ? 'url(#arrowhead-selected)' : 'url(#arrowhead)')
    },
    setLabels (mode) {
      pages.select('.page-label').text(node => labelText(node, mode))
    },
    focusPage (id) {
      pages.filter(node => node.id === id).node()?.focus()
    },
    zoomBy (factor) {
      svg.call(zoom.scaleBy, factor)
    },
    resetZoom () {
      svg.call(zoom.transform, d3.zoomIdentity)
    }
  }
}

// An arrowhead for the end of link lines. refX puts its tip at the end of the
// line, which layout.js stops at the target's edge. A marker is drawn in its
// own colour, not the line's, so a highlighted arrow needs a marker of its own.
function addArrowhead (defs, id, className) {
  defs.append('marker')
    .attr('id', id)
    .attr('viewBox', '0 -5 10 10')
    .attr('refX', 10)
    .attr('markerWidth', 7)
    .attr('markerHeight', 7)
    .attr('orient', 'auto')
    .append('path')
    .attr('class', className)
    .attr('d', 'M0,-5L10,0L0,5Z')
}

function drawAxis (parent, axis) {
  const group = parent.append('g').attr('class', 'axis')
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

function drawLane (parent, { lane, width }) {
  const group = parent.append('g').attr('class', 'lane')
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
    .attr('y', lane.top + LANE_LABEL_ROOM - 10) // the label's baseline, in the room layout.js keeps free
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
  if (node.earliest) lines.push('Earliest found: the oldest date among the pages found, not necessarily where the claim started')
  if (!node.reached) lines.push(`Couldn't be used: ${node.error}`)
  lines.push(node.url)
  return lines.join('\n')
}

// The label under a page, cut to LABEL_MAX characters. The layout leaves the
// same room whichever is shown, so switching never moves a page
function labelText (node, mode) {
  return shorten(pageLabel(node, mode), LABEL_MAX)
}

// "The Exampleton Ledger" -> "The Exampleton Ledg…" when longer than max
function shorten (text, max) {
  return text.length <= max ? text : text.slice(0, max - 1) + '…'
}
