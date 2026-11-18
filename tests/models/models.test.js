import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPage, wasFetched, FETCH_STATUS } from '../../src/models/page.js'
import { createLink } from '../../src/models/link.js'
import { createInvestigation, finishInvestigation, INVESTIGATION_STATUS, STOP_REASON } from '../../src/models/investigation.js'

test('createPage fills in metadata and defaults missing values to null', () => {
  const page = createPage({
    url: 'https://www.example.com/a',
    fetchStatus: FETCH_STATUS.OK,
    statusCode: 200,
    metadata: { title: 'A story', date: '2026-01-01T00:00:00.000Z', dateSource: 'schema:datePublished' }
  })

  assert.deepEqual(page, {
    url: 'https://www.example.com/a',
    requestedUrl: 'https://www.example.com/a', // same as url when there was no redirect
    depth: 0,
    fetchStatus: 'ok',
    statusCode: 200,
    error: null,
    title: 'A story',
    titleSource: null,
    siteName: null,
    author: null,
    date: '2026-01-01T00:00:00.000Z',
    dateSource: 'schema:datePublished'
  })
})

test('createPage keeps the requested url when it differs after a redirect', () => {
  const page = createPage({ url: 'https://new.example/a', requestedUrl: 'https://old.example/a', depth: 2, fetchStatus: FETCH_STATUS.FAILED, error: 'boom' })
  assert.equal(page.requestedUrl, 'https://old.example/a')
  assert.equal(page.depth, 2)
  assert.equal(page.error, 'boom')
})

test('FETCH_STATUS values can\'t be changed by accident', () => {
  assert.ok(Object.isFrozen(FETCH_STATUS))
  assert.deepEqual(Object.values(FETCH_STATUS), ['ok', 'noArticle', 'failed', 'timedOut', 'notHtml', 'outOfScope', 'blockedByRobots'])
})

test('wasFetched is true only for pages whose html was downloaded', () => {
  const fetched = status => wasFetched(createPage({ url: 'https://a.example/', fetchStatus: status }))

  assert.equal(fetched(FETCH_STATUS.OK), true)
  assert.equal(fetched(FETCH_STATUS.NO_ARTICLE), true)
  assert.equal(fetched(FETCH_STATUS.FAILED), false)
  assert.equal(fetched(FETCH_STATUS.TIMED_OUT), false)
  assert.equal(fetched(FETCH_STATUS.NOT_HTML), false)
  assert.equal(fetched(FETCH_STATUS.OUT_OF_SCOPE), false)
  assert.equal(fetched(FETCH_STATUS.BLOCKED_BY_ROBOTS), false)
})

test('createLink records source, target, text, sentence and same-site flag', () => {
  assert.deepEqual(createLink('https://a.example/1', 'https://b.example/2', 'a source', 'It said so, a source shows.', false), {
    source: 'https://a.example/1',
    target: 'https://b.example/2',
    linkText: 'a source',
    contextSentence: 'It said so, a source shows.',
    isInternal: false
  })
})

test('createInvestigation starts running with no finish time or results', () => {
  const investigation = createInvestigation({
    startUrl: 'https://www.example.com/a',
    maxDepth: 2,
    maxPages: 25,
    timeLimitMs: 90_000,
    now: new Date('2026-11-10T12:00:00Z')
  })

  assert.deepEqual(investigation, {
    startUrl: 'https://www.example.com/a',
    maxDepth: 2,
    maxPages: 25,
    timeLimitMs: 90_000,
    status: 'running',
    startedAt: '2026-11-10T12:00:00.000Z',
    finishedAt: null,
    pagesFetched: 0,
    unfollowed: 0,
    waitedMs: 0,
    stopReason: null
  })
})

test('finishInvestigation returns a finished copy with results and leaves the original alone', () => {
  const running = createInvestigation({ startUrl: 'https://a.example', maxDepth: 1, maxPages: 10, now: new Date('2026-11-10T12:00:00Z') })

  const done = finishInvestigation(running, {
    pagesFetched: 10,
    unfollowed: 4,
    waitedMs: 3200,
    stopReason: STOP_REASON.PAGE_CAP,
    now: new Date('2026-11-10T12:01:00Z')
  })
  assert.equal(done.waitedMs, 3200)
  assert.equal(done.status, INVESTIGATION_STATUS.DONE) // done by default
  assert.equal(done.finishedAt, '2026-11-10T12:01:00.000Z')
  assert.equal(done.pagesFetched, 10)
  assert.equal(done.unfollowed, 4)
  assert.equal(done.stopReason, 'pageCap')
  assert.equal(running.status, 'running', 'original not changed')

  const failed = finishInvestigation(running, { status: INVESTIGATION_STATUS.FAILED })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.stopReason, 'complete') // complete by default
  assert.equal(failed.waitedMs, 0) //            kept from the running investigation
  assert.equal(STOP_REASON.TIME_LIMIT, 'timeLimit')
})

test('createInvestigation can start queued, for a crawl that waits its turn', () => {
  const investigation = createInvestigation({ startUrl: 'https://a.example', maxDepth: 2, maxPages: 25, timeLimitMs: 90_000, status: INVESTIGATION_STATUS.QUEUED })
  assert.equal(investigation.status, 'queued')
  assert.equal(investigation.finishedAt, null)
  assert.equal(investigation.stopReason, null)
})

test('the statuses and stop reasons for crawls that never finished can\'t be changed by accident', () => {
  assert.equal(INVESTIGATION_STATUS.QUEUED, 'queued')
  assert.equal(STOP_REASON.INTERRUPTED, 'interrupted')
  assert.equal(STOP_REASON.ERROR, 'error')
  assert.ok(Object.isFrozen(INVESTIGATION_STATUS))
  assert.ok(Object.isFrozen(STOP_REASON))
})
