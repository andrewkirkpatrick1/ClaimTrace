import { toGraph, summarize } from './graph/graphModel.js'
import { computeLayout } from './graph/layout.js'
import { drawGraph } from './graph/draw.js'
import { selectionDetails } from './graph/details.js'
import { ZOOM_LIMITS } from './graph/zoom.js'
import { doneText, progressText, failureText } from './investigation/messages.js'
import { readAddress, investigationAddress } from './investigation/address.js'
import { startInvestigation, getInvestigation } from './investigation/apiClient.js'
import { nextPoll, FIRST_POLL } from './investigation/polling.js'

// The graph page's starting point. It shows what the page's address asks for
// (address.js): the form on its own, the made-up example, or one investigation,
// which it follows until it has finished and then draws. The form starts an
// investigation and moves the page to that investigation's own address. The
// decisions are in the pure modules in graph/ and investigation/; this file
// does what only a browser can: the page's elements, the address bar, timers
// and drawing.

// The made-up investigation, in exactly the shape GET /api/investigations/:id returns
const DEMO_DATA_URL = '/demo/fake-investigation.json'

const status = document.querySelector('#status')
const statusAction = document.querySelector('#status-action')
const announcer = document.querySelector('#announcer')
const form = document.querySelector('#start-form')
const urlInput = document.querySelector('#url')
const startButton = document.querySelector('#start-button')
const formMessage = document.querySelector('#form-message')
const result = document.querySelector('#result')
const graphElement = document.querySelector('#graph')
const detailsElement = document.querySelector('#details')

// What's on the page now. Only showView, showResult and select change these.
let graph = null //     the drawn investigation's nodes and edges, or null
let drawing = null //   what drawGraph returned: showSelection, zoomBy, resetZoom
let selection = null // what's selected in the graph, or null
let sending = false //  true while the form's request is on its way
let pollTimer = null // the timer for the next question to the server, while following one
let whenVisible = null // a question held back while the tab is hidden, asked when it's shown

// Counts the views shown. Work that waits (loading the example) notes the number
// when it starts and does nothing if it has changed by the time it's back: the
// visitor has moved on (the Back button, say), and a late answer mustn't draw
// over what they're looking at now.
let viewNumber = 0

/*************************************************************
showView(address)
Functionality: Shows what an address asks for (readAddress's answer):
    form           the form, nothing else
    demo           the made-up investigation, drawn
    investigation  followed until it has finished, then drawn (or
                   why it failed shown)
    badAddress     says the address doesn't name an investigation
  The form stays on the page in every view, so another investigation
  can be started from anywhere.
*************************************************************/
async function showView (address) {
  const thisView = ++viewNumber
  stopFollowing()
  hideResult()
  hideAction()
  announcer.textContent = ''

  switch (address.view) {
    case 'demo': {
      status.textContent = 'Loading the example…'
      const answer = await loadDemo()
      if (thisView !== viewNumber) return
      if (answer.error) {
        status.textContent = `The example couldn't be loaded: ${answer.error}`
        return
      }
      showResult(answer.body, 'A made-up example, not a real crawl. ')
      return
    }
    case 'investigation':
      followInvestigation(address.id, thisView)
      return
    case 'badAddress':
      status.textContent = `"${address.text}" isn't an investigation's number, so there's nothing to show here. Start a new one above.`
      return
    default:
      status.textContent = ''
  }
}

/*************************************************************
followInvestigation(id, thisView)
Functionality: Asks the server how investigation id is going, shows
  the answer, and asks again until it has finished: then draws it, or
  says why it failed. What to do after each answer is nextPoll's
  decision (polling.js); this only carries it out.

  - Asks again with setTimeout once each answer is back, never on a
    fixed beat (setInterval), so a slow answer can't have the next
    question sent before it arrives.
  - While the tab is hidden, a question that comes due is held back
    and asked as soon as the tab is shown again: nobody is looking,
    and a page left open in a background tab shouldn't ask the server
    once a second all day.
  - Stops as soon as the visitor moves to another view (showView calls
    stopFollowing, and an answer for an old view is ignored).
*************************************************************/
function followInvestigation (id, thisView) {
  let state = FIRST_POLL
  status.textContent = `Loading investigation ${id}…`

  const ask = async () => {
    pollTimer = null
    if (thisView !== viewNumber) return
    if (document.hidden) {
      whenVisible = ask
      return
    }

    const answer = await getInvestigation(id)
    if (thisView !== viewNumber) return
    const next = nextPoll(state, answer)
    state = next.state
    const { action } = next

    switch (action.type) {
      case 'wait':
        status.textContent = answer.ok
          ? progressText(answer.body.investigation, answer.body.progress)
          // The reason is kept for when it gives up; until then, only that it's retrying
          : `Having trouble reaching the server. Trying again in ${action.delayMs / 1000} s…`
        pollTimer = setTimeout(ask, action.delayMs)
        return
      case 'draw':
        showResult(answer.body)
        announce(status.textContent)
        return
      case 'failed':
        showFailure(answer.body)
        return
      case 'notFound':
        status.textContent = `${action.message.replace(/\.$/, '')}. Start a new investigation above.`
        announce(status.textContent)
        return
      default: // giveUp
        status.textContent = action.message
        showAction('Try again', () => showView(readAddress(location.search)))
        announce(status.textContent)
    }
  }

  ask()
}

function stopFollowing () {
  clearTimeout(pollTimer)
  pollTimer = null
  whenVisible = null
}

// A failed investigation: why, and a button that fills in the form to start it
// again (the visitor still presses Trace it, so nothing starts by surprise)
function showFailure ({ investigation, pages }) {
  status.textContent = failureText(investigation, pages)
  showAction('Start it again', () => {
    urlInput.value = investigation.startUrl
    form.elements.depth.value = String(investigation.maxDepth)
    formMessage.textContent = ''
    startButton.focus()
  })
  announce(status.textContent)
}

// The button next to the status line, doing onClick when pressed
function showAction (label, onClick) {
  statusAction.textContent = label
  statusAction.onclick = onClick
  statusAction.hidden = false
}

function hideAction () {
  statusAction.hidden = true
  statusAction.onclick = null
}

// A screen reader reads this out once (role="status"), unlike the status line
function announce (text) {
  announcer.textContent = text
}

// The made-up investigation from public/demo/: { body } or { error }
async function loadDemo () {
  try {
    const response = await fetch(DEMO_DATA_URL)
    if (!response.ok) return { error: `the server answered ${response.status}` }
    return { body: await response.json() }
  } catch (error) {
    return { error: error.message }
  }
}

/*************************************************************
showResult(answer, prefix)
Functionality: Draws a finished investigation ({ investigation,
  pages, links }, as the API returns it), with its summary in the
  status line after prefix, and an empty details box.
*************************************************************/
function showResult (answer, prefix = '') {
  if (typeof d3 === 'undefined') {
    status.textContent = 'D3 didn\'t load, so the graph can\'t be drawn.'
    return
  }
  graph = toGraph(answer)
  selection = null
  status.textContent = prefix + doneText(answer.investigation, summarize(graph))
  // Shown before drawing, so the drawing goes into a box that's on the page
  result.hidden = false
  drawing = drawGraph(graphElement, computeLayout(graph, { d3 }), { d3, onSelect: select })
  showDetails(null)
}

function hideResult () {
  result.hidden = true
  graph = null
  drawing = null
  selection = null
}

// Every change to the selection goes through here, which shows it in the graph
// and in the details box
function select (next) {
  if (!drawing) return
  selection = next
  drawing.showSelection(selection)
  showDetails(selectionDetails(graph, selection))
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

/*************************************************************
submitForm(event)
Functionality: Starts an investigation from the form. The url and
  depth go to the server as they are: it checks them, and if it turns
  the request down, its sentence is shown under the form. If it takes
  it on, the page moves to the investigation's own address
  (history.pushState: the address bar changes and Back returns here,
  without loading the page again).
*************************************************************/
async function submitForm (event) {
  // The browser would otherwise send the form itself and load a new page
  event.preventDefault()
  if (sending) return

  setSending(true)
  formMessage.textContent = ''
  const answer = await startInvestigation({ url: urlInput.value, depth: Number(form.elements.depth.value) })
  setSending(false)

  if (!answer.ok) {
    formMessage.textContent = answer.message
    urlInput.focus()
    return
  }
  history.pushState(null, '', investigationAddress(answer.body.id))
  showView({ view: 'investigation', id: answer.body.id })
}

// While the request is out the button can't be pressed again (Enter in the url
// box doesn't send the form either while its button is disabled)
function setSending (value) {
  sending = value
  startButton.disabled = value
  startButton.textContent = value ? 'Starting…' : 'Trace it'
  form.setAttribute('aria-busy', String(value))
}

// Set up once: these work on whatever is drawn at the time
form.addEventListener('submit', submitForm)
document.querySelector('#zoom-in').addEventListener('click', () => drawing?.zoomBy(ZOOM_LIMITS.step))
document.querySelector('#zoom-out').addEventListener('click', () => drawing?.zoomBy(1 / ZOOM_LIMITS.step))
document.querySelector('#zoom-reset').addEventListener('click', () => drawing?.resetZoom())
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && selection) select(null)
})
// Back and Forward change the address without loading the page: show what it says now
window.addEventListener('popstate', () => showView(readAddress(location.search)))
// A question held back while the tab was hidden is asked as soon as it's shown
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !whenVisible) return
  const ask = whenVisible
  whenVisible = null
  ask()
})

showView(readAddress(location.search))
