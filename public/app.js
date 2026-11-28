// The graph page's starting point. For now (Milestone 6, step 1) it only shows
// that the page, its own files and D3 all arrive from the server; the graph is
// drawn here from step 3.

const status = document.querySelector('#status')

if (typeof d3 === 'undefined') {
  status.textContent = 'D3 didn\'t load, so the graph can\'t be drawn.'
} else {
  status.textContent = `Page and D3 ${d3.version} loaded. The graph comes next.`
}
