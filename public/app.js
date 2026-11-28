import { toGraph, summarize, formatDate } from './graph/graphModel.js'
import { computeLayout } from './graph/layout.js'
import { drawGraph } from './graph/draw.js'
import { selectionDetails } from './graph/details.js'
import { ZOOM_LIMITS } from './graph/zoom.js'

// The graph page's starting point: loads an investigation, lays it out, draws
// it, and keeps track of what's selected. Until Milestone 7 the investigation
// is the made-up one in public/demo/.

// Made-up data in exactly the shape GET /api/investigations/:id returns, loaded
// the same way, so Milestone 7 only has to change this address
const INVESTIGATION_URL = '/demo/fake-investigation.json'

const status = document.querySelector('#status')
const graphElement = document.querySelector('#graph')
const detailsElement = document.querySelector('#details')

/*************************************************************
describe(summary)
Functionality: One line about the graph, for the status line:
  "16 pages (10 reached) and 17 links. Dated from 2 May 2019 to
  12 Oct 2026; 9 pages have no date."
*************************************************************/
function describe ({ pages, reached, links, dated, undated, oldest, newest }) {
  const counts = `${pages} pages (${reached} reached) and ${links} links.`
  if (dated === 0) return `${counts} None of the pages has a date.`
  const range = `Dated from ${formatDate(oldest)} to ${formatDate(newest)}`
  return undated === 0 ? `${counts} ${range}.` : `${counts} ${range}; ${undated} ${undated === 1 ? 'page has' : 'pages have'} no date.`
}

/*************************************************************
showDetails(details)
Functionality: Fills the details box with a heading and a list of
  label / value rows (from selectionDetails), or the hint when nothing
  is selected. Everything is set with textContent, never as HTML:
  titles and sentences come from crawled pages, and a page could put
  HTML (even a script) in its title.
*************************************************************/
function showDetails (details) {
  if (!details) {
    const hint = document.createElement('p')
    hint.className = 'details-empty'
    hint.textContent = 'Click a page or an arrow in the graph to see its details here.'
    detailsElement.replaceChildren(hint)
    return
  }

  const heading = document.createElement('h2')
  heading.textContent = details.heading
  const list = document.createElement('dl')
  for (const row of details.rows) {
    const label = document.createElement('dt')
    label.textContent = row.label
    const value = document.createElement('dd')
    if (row.href) {
      const link = document.createElement('a')
      link.href = row.href
      link.textContent = row.value
      // A new tab, and the opened page gets no handle back to this one
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      value.append(link)
    } else {
      value.textContent = row.value
    }
    list.append(label, value)
  }
  detailsElement.replaceChildren(heading, list)
}

async function main () {
  if (typeof d3 === 'undefined') {
    status.textContent = 'D3 didn\'t load, so the graph can\'t be drawn.'
    return
  }

  let graph
  try {
    const response = await fetch(INVESTIGATION_URL)
    if (!response.ok) throw new Error(`the server answered ${response.status}`)
    graph = toGraph(await response.json())
  } catch (error) {
    status.textContent = `The investigation couldn't be loaded: ${error.message}`
    return
  }
  status.textContent = describe(summarize(graph))

  // The one piece of state on the page: what's selected. Every change goes
  // through select(), which shows it in the graph and in the details box.
  let selection = null
  const select = next => {
    selection = next
    drawing.showSelection(selection)
    showDetails(selectionDetails(graph, selection))
  }

  const drawing = drawGraph(graphElement, computeLayout(graph, { d3 }), { d3, onSelect: select })

  document.querySelector('#zoom-in').addEventListener('click', () => drawing.zoomBy(ZOOM_LIMITS.step))
  document.querySelector('#zoom-out').addEventListener('click', () => drawing.zoomBy(1 / ZOOM_LIMITS.step))
  document.querySelector('#zoom-reset').addEventListener('click', () => drawing.resetZoom())
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && selection) select(null)
  })
}

main()
