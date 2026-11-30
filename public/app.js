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
const detailsHeading = document.querySelector('#details-heading')
const detailsClose = document.querySelector('#details-close')
const detailsBody = document.querySelector('#details-body')

// What's on the page now. Only showView, showResult and select change these.
let graph = null //     the drawn investigation's nodes and edges, or null
let drawing = null //   what drawGraph returned: showSelection, setLabels, focusPage, zoomBy, resetZoom
let selection = null // what's selected in the graph, or null
let labelMode = 'site' // what's written under each page: 'site' or 'title' (the radios above the graph).
//                       Kept while the page is open, so the next investigation drawn keeps it too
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
  status line after prefix, and an empty details panel.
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
  drawing = drawGraph(graphElement, computeLayout(graph, { d3 }), { d3, onSelect: select, labelMode })
  showDetails(null)
}

function hideResult () {
  result.hidden = true
  graph = null
  drawing = null
  selection = null
}

/*************************************************************
select(next, how)
Functionality: Every change to the selection goes through here. It
  shows the selection in the graph and in the details panel, then
  decides where keyboard focus goes, from how it was made:

    'pointer'   a click or tap in the graph. Focus stays where it is
                (moving it would pull a mouse user away from the
                graph). On a narrow screen, where the panel is under
                the graph, it's scrolled into view if it's out of sight.
    'keyboard'  Enter or Space on a page, or Escape
    'panel'     a button in the panel (a page or link it names, ×)

  From the keyboard or the panel, selecting something moves focus to
  the panel's heading: a screen reader reads the new heading out, and
  the panel button just pressed is gone once the panel is redrawn, so
  focus has to be put somewhere on purpose. Clearing the selection
  puts focus back on the page in the graph that was selected (for a
  link, the page it's on), so the visitor carries on from there.

IN:  next - { type: 'page', id }, { type: 'link', id } or null
     how  - 'pointer', 'keyboard' or 'panel'
*************************************************************/
function select (next, how = 'pointer') {
  if (!drawing) return
  const previous = selection
  selection = next
  drawing.showSelection(selection)
  showDetails(selectionDetails(graph, selection))

  if (how === 'pointer') {
    if (selection) revealPanel()
  } else if (selection) {
    detailsHeading.focus()
  } else if (previous) {
    drawing.focusPage(pageOf(previous))
  }
}

// The page a selection belongs to: the page itself, or the page a link is on
function pageOf (chosen) {
  if (chosen.type === 'page') return chosen.id
  return graph.edges.find(edge => edge.id === chosen.id)?.source
}

// After a tap, scrolls the panel into view if less than about 100 px of it
// shows. Only happens on a narrow screen: beside the graph, the panel's top is
// always in view. Smooth, unless the visitor asked their system for less motion.
function revealPanel () {
  if (detailsElement.getBoundingClientRect().top < window.innerHeight - 100) return
  const lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  detailsElement.scrollIntoView({ block: 'start', behavior: lessMotion ? 'auto' : 'smooth' })
}

/*************************************************************
showDetails(details)
Functionality: Fills the details panel from selectionDetails: the
  heading, the label / value rows, and for a page its links out and
  in. With nothing selected, the hint, and no × button.

  A row's value is shown as:
    href    a link, opening in a new tab
    select  a button that selects that page (From, To)
    parts   the sentence, with the link's own words in <mark>
    else    plain text

  Everything is set as text, never as HTML (textContent, or strings
  given to append, which become text nodes): titles, link text and
  sentences come from crawled pages, and a page could put HTML, even
  a script, in its title.

  The buttons get no click handler of their own: they carry what they
  select in data-select-type / data-select-id, and one listener on
  the panel (set up once, at the bottom of this file) handles them all.
*************************************************************/
function showDetails (details) {
  detailsClose.hidden = !details
  if (!details) {
    detailsHeading.textContent = 'Details'
    detailsBody.replaceChildren(textElement('p', 'Click a page or an arrow in the graph to see its details here.', 'details-empty'))
    return
  }

  detailsHeading.textContent = details.heading
  const list = document.createElement('dl')
  for (const row of details.rows) list.append(textElement('dt', row.label), rowValue(row))

  const parts = [list]
  if (details.linksOut) {
    parts.push(...linkList('Links to', details.linksOut), ...linkList('Linked from', details.linksIn))
  }
  detailsBody.replaceChildren(...parts)
}

function rowValue (row) {
  const value = document.createElement('dd')
  if (row.href) {
    const link = textElement('a', row.value)
    link.href = row.href
    // A new tab, and the opened page gets no handle back to this one
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    value.append(link)
  } else if (row.select) {
    value.append(selectButton([row.value], row.select, 'details-jump'))
  } else if (row.parts) {
    value.append(row.parts.before, textElement('mark', row.parts.link), row.parts.after)
  } else {
    value.textContent = row.value
  }
  return value
}

// A heading with the count, then a button per link (the page at its other end,
// and the link's words), or "None" when there are none
function linkList (title, links) {
  const heading = textElement('h3', `${title} (${links.length})`)
  if (links.length === 0) return [heading, textElement('p', 'None in this investigation.', 'link-list-none')]

  const list = document.createElement('ul')
  list.className = 'link-list'
  for (const link of links) {
    const content = [textElement('span', link.label, 'link-page'), textElement('span', `“${link.linkText}”`, 'link-words')]
    const item = document.createElement('li')
    item.append(selectButton(content, { type: 'link', id: link.linkId }))
    list.append(item)
  }
  return [heading, list]
}

// A button that selects chosen ({ type, id }) when pressed, holding content
function selectButton (content, chosen, className = '') {
  const button = document.createElement('button')
  button.type = 'button'
  if (className) button.className = className
  button.dataset.selectType = chosen.type
  button.dataset.selectId = chosen.id
  button.append(...content)
  return button
}

// An element holding text (never HTML)
function textElement (tag, text, className = '') {
  const element = document.createElement(tag)
  if (className) element.className = className
  element.textContent = text
  return element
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
  if (event.key === 'Escape' && selection) select(null, 'keyboard')
})
detailsClose.addEventListener('click', () => select(null, 'panel'))
// "Label pages by": a change event fires when a radio becomes the chosen one
// (clicked, or reached with the arrow keys), never when it's chosen already
document.querySelector('.label-switch').addEventListener('change', event => {
  labelMode = event.target.value
  drawing?.setLabels(labelMode)
})
// One listener for every button the panel draws, now and later (event
// delegation): a click on a button, or on the text inside it, bubbles up to the
// panel, and closest() finds the button it was in
detailsBody.addEventListener('click', event => {
  const button = event.target.closest('button[data-select-type]')
  if (!button) return
  select({ type: button.dataset.selectType, id: button.dataset.selectId }, 'panel')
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
