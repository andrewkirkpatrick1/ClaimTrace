import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextPoll, POLL, FIRST_POLL } from '../../public/investigation/polling.js'

// What the page does after each answer while it follows an investigation

const answerWith = status => ({ ok: true, status: 200, body: { investigation: { status }, progress: null, pages: [], links: [] } })
const failed = (kind, message = 'It went wrong.') => ({ ok: false, kind, status: null, message })

test('asks again every second while the investigation is queued or running', () => {
  assert.deepEqual(POLL.everyMs, 1000)
  for (const status of ['queued', 'running']) {
    assert.deepEqual(nextPoll(FIRST_POLL, answerWith(status)), { state: { failures: 0 }, action: { type: 'wait', delayMs: 1000 } })
  }
})

test('stops asking once it\'s done or failed', () => {
  assert.deepEqual(nextPoll(FIRST_POLL, answerWith('done')).action, { type: 'draw' })
  assert.deepEqual(nextPoll(FIRST_POLL, answerWith('failed')).action, { type: 'failed' })
})

test('a status it doesn\'t know stops it, saying so', () => {
  assert.deepEqual(nextPoll(FIRST_POLL, answerWith('paused')).action, {
    type: 'giveUp',
    message: 'The server says this investigation is "paused", which this page doesn\'t know how to show.'
  })
})

test('a server in trouble or out of reach is asked again, waiting longer each time, then given up on', () => {
  assert.deepEqual(POLL.retryMs, [2000, 4000, 8000, 16000])
  for (const kind of ['serverError', 'unreachable']) {
    let state = FIRST_POLL
    const delays = []
    for (let i = 0; i < 4; i++) {
      const next = nextPoll(state, failed(kind))
      assert.equal(next.action.type, 'wait', kind)
      delays.push(next.action.delayMs)
      state = next.state
    }
    assert.deepEqual(delays, [2000, 4000, 8000, 16000], kind)

    const last = nextPoll(state, failed(kind, 'Couldn\'t reach the ClaimTrace server.'))
    assert.deepEqual(last.action, { type: 'giveUp', message: 'Lost contact with the server: Couldn\'t reach the ClaimTrace server.' }, kind)
    assert.equal(last.state.failures, 5)
  }
})

test('a good answer starts the count of failures again', () => {
  let { state } = nextPoll(FIRST_POLL, failed('unreachable'))
  state = nextPoll(state, failed('unreachable')).state
  assert.equal(state.failures, 2)

  const recovered = nextPoll(state, answerWith('running'))
  assert.deepEqual(recovered.state, { failures: 0 })
  assert.deepEqual(nextPoll(recovered.state, failed('serverError')).action, { type: 'wait', delayMs: 2000 })
})

test('no such investigation, or a refused request, stops at once: asking again gets the same answer', () => {
  assert.deepEqual(nextPoll(FIRST_POLL, failed('notFound', 'No investigation with id 7')).action, { type: 'notFound', message: 'No investigation with id 7' })
  assert.deepEqual(nextPoll(FIRST_POLL, failed('refused', 'GET isn\'t allowed here.')).action, { type: 'giveUp', message: 'GET isn\'t allowed here.' })
  assert.equal(nextPoll({ failures: 3 }, failed('notFound')).state.failures, 3)
})
