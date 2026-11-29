import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatServerEvent, logServerEvent, shouldLog } from '../../src/output/serverLog.js'

const TIME = new Date('2026-11-19T14:03:30.101Z')
const STAMP = '2026-11-19T14:03:30.101Z  '

test('each event becomes one line starting with the time', () => {
  const rows = [
    [{ type: 'listening', url: 'http://127.0.0.1:3000', dbPath: '/data/claimtrace.db' }, 'listening on http://127.0.0.1:3000 (database /data/claimtrace.db)'],
    [{ type: 'swept', count: 1 }, 'marked 1 unfinished investigation as interrupted: the server stopped last time before they finished'],
    [{ type: 'swept', count: 2 }, 'marked 2 unfinished investigations as interrupted: the server stopped last time before they finished'],
    [{ type: 'request', method: 'POST', path: '/api/investigations', status: 202, ms: 3 }, 'POST /api/investigations 202 3 ms'],
    [{ type: 'started', id: 7, url: 'https://www.example.com/story' }, 'crawl 7 started: https://www.example.com/story'],
    [{ type: 'finished', id: 7, status: 'done', pages: 19 }, 'crawl 7 finished: done, 19 pages'],
    [{ type: 'finished', id: 8, status: 'failed', pages: 1 }, 'crawl 8 finished: failed, 1 page'],
    [{ type: 'stopping', signal: 'SIGTERM' }, 'stopping (SIGTERM): no new requests or crawls'],
    [{ type: 'stopped', interrupted: 0 }, 'stopped'],
    [{ type: 'stopped', interrupted: 1 }, 'stopped: marked 1 unfinished investigation as interrupted'],
    [{ type: 'stopped', interrupted: 3 }, 'stopped: marked 3 unfinished investigations as interrupted'],
    [{ type: 'mystery', id: 1 }, 'mystery: {"type":"mystery","id":1}']
  ]
  for (const [event, text] of rows) {
    assert.deepEqual(formatServerEvent(event, TIME), { stream: 'stdout', text: STAMP + text }, event.type)
  }
})

test('errors go to stderr with their stack, saying which crawl they came from', () => {
  const error = new TypeError('page is undefined')

  const fromCrawl = formatServerEvent({ type: 'error', id: 7, error }, TIME)
  assert.equal(fromCrawl.stream, 'stderr')
  assert.ok(fromCrawl.text.startsWith(STAMP + 'error in crawl 7: TypeError: page is undefined\n    at '), fromCrawl.text)

  const fromRequest = formatServerEvent({ type: 'error', error }, TIME)
  assert.ok(fromRequest.text.startsWith(STAMP + 'error: TypeError: page is undefined\n    at '), fromRequest.text)

  // Anything can be thrown, not only Errors
  assert.equal(formatServerEvent({ type: 'error', error: 'just text' }, TIME).text, STAMP + 'error: just text')
})

test('logServerEvent writes each line, with a line break, to the stream it belongs on', () => {
  const written = { stdout: '', stderr: '' }
  const stdout = { write: text => { written.stdout += text } }
  const stderr = { write: text => { written.stderr += text } }
  const options = { now: () => TIME, stdout, stderr }

  logServerEvent({ type: 'stopped', interrupted: 0 }, options)
  logServerEvent({ type: 'error', error: 'oops' }, options)

  assert.deepEqual(written, { stdout: STAMP + 'stopped\n', stderr: STAMP + 'error: oops\n' })
})

test('shouldLog leaves out only successful GETs of one investigation, the page\'s progress checks', () => {
  const request = (method, path, status) => ({ type: 'request', method, path, status, ms: 1 })
  assert.equal(shouldLog(request('GET', '/api/investigations/7', 200)), false)

  const logged = [
    request('GET', '/api/investigations/7', 404), //  not there: worth knowing
    request('GET', '/api/investigations/7', 500), //  a bug
    request('POST', '/api/investigations', 202),
    request('GET', '/api/investigations', 200), //    the list, not one investigation
    request('GET', '/api/investigations/7/x', 404),
    request('GET', '/', 200),
    request('DELETE', '/api/investigations/7', 405),
    // Neither is answered 200 today, but if one ever is, it isn't a progress check
    request('PATCH', '/api/investigations/7', 200),
    request('GET', '/api/investigations/7/pages', 200),
    { type: 'started', id: 7, url: 'https://www.example.com/story' },
    { type: 'finished', id: 7, status: 'done', pages: 19 },
    { type: 'error', id: 7, error: new Error('oops') }
  ]
  for (const event of logged) {
    assert.equal(shouldLog(event), true, JSON.stringify(event))
  }
})
