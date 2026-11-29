/*************************************************************
Polling
A crawl runs in the background on the server, so the page asks how
it's going (GET /api/investigations/<id>) again and again until it
has finished. nextPoll decides what to do after each answer: ask
again in a second, draw the result, show why it failed, or stop
asking.

It only decides. app.js does the asking, the waiting (setTimeout)
and the drawing, so every case here can be tested without a server,
a clock or a browser.

When a request fails, it depends why:
  - the server is in trouble or out of reach (serverError,
    unreachable): ask again, waiting longer each time (2, 4, 8, 16 s,
    "backing off"), so a server that's restarting isn't asked every
    second. Four retries is about half a minute; after that the page
    stops and says so, with a button to try again.
  - there's no such investigation (notFound), or the server refused
    the request: asking again would get the same answer, so stop.
A good answer starts the count of failures again from 0.
*************************************************************/

export const POLL = Object.freeze({
  everyMs: 1000, //                     between answers while it's queued or running
  retryMs: Object.freeze([2000, 4000, 8000, 16000]) // after the 1st, 2nd... failure in a row
})

// Before the first answer: no failures yet
export const FIRST_POLL = Object.freeze({ failures: 0 })

/*************************************************************
nextPoll(state, answer)
Functionality: What to do after one answer to GET /api/investigations/<id>.

IN:  state  - { failures } from the last nextPoll (FIRST_POLL to start)
     answer - what getInvestigation returned (apiClient.js)
OUT: { state, action }
       state  - to pass to the next nextPoll
       action - one of:
         { type: 'wait', delayMs }  ask again after delayMs
         { type: 'draw' }           done: draw answer.body
         { type: 'failed' }         the investigation failed: say why
                                    (answer.body has its stopReason)
         { type: 'notFound', message }  no such investigation: stop
         { type: 'giveUp', message }    stop asking, and say why
*************************************************************/
export function nextPoll ({ failures }, answer) {
  if (answer.ok) return afterAnswer(answer.body.investigation.status)

  if (answer.kind === 'notFound') return stop({ type: 'notFound', message: answer.message }, failures)

  if (answer.kind === 'serverError' || answer.kind === 'unreachable') {
    const failuresNow = failures + 1
    if (failuresNow <= POLL.retryMs.length) {
      return { state: { failures: failuresNow }, action: { type: 'wait', delayMs: POLL.retryMs[failuresNow - 1] } }
    }
    return stop({ type: 'giveUp', message: `Lost contact with the server: ${answer.message}` }, failuresNow)
  }

  // refused: the server said no to the request itself, so it would say no again
  return stop({ type: 'giveUp', message: answer.message }, failures)
}

// A good answer: what its status says to do. The failures count starts again.
function afterAnswer (status) {
  const state = { failures: 0 }
  switch (status) {
    case 'queued':
    case 'running':
      return { state, action: { type: 'wait', delayMs: POLL.everyMs } }
    case 'done':
      return { state, action: { type: 'draw' } }
    case 'failed':
      return { state, action: { type: 'failed' } }
    default:
      // A status added on the server and forgotten here: asking again won't help
      return { state, action: { type: 'giveUp', message: `The server says this investigation is "${status}", which this page doesn't know how to show.` } }
  }
}

function stop (action, failures) {
  return { state: { failures }, action }
}
