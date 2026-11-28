import { toGraph, summarize } from './graph/graphModel.js'

// The graph page's starting point. For now (Milestone 6, step 2) it loads the
// made-up investigation, turns it into a graph and describes it in one line;
// the graph is drawn from step 3.

// Made-up data in exactly the shape GET /api/investigations/:id returns, loaded
// the same way, so Milestone 7 only has to change this address
const INVESTIGATION_URL = '/demo/fake-investigation.json'

const status = document.querySelector('#status')

// "2 May 2019". UTC, because the dates are stored in UTC: in a time zone
// behind it, a page dated just after midnight would show the day before.
const formatDate = date => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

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

async function main () {
  if (typeof d3 === 'undefined') {
    status.textContent = 'D3 didn\'t load, so the graph can\'t be drawn.'
    return
  }

  try {
    const response = await fetch(INVESTIGATION_URL)
    if (!response.ok) throw new Error(`the server answered ${response.status}`)
    const graph = toGraph(await response.json())
    status.textContent = describe(summarize(graph))
  } catch (error) {
    status.textContent = `The investigation couldn't be loaded: ${error.message}`
  }
}

main()
