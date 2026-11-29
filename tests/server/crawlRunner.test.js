import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCrawlRunner, RUNNER_LIMITS } from '../../src/server/crawlRunner.js'
import { crawl } from '../../src/crawl/crawler.js'
import { openDatabase, closeDatabase, IN_MEMORY } from '../../src/db/database.js'
import { loadCrawl, listInvestigations, markUnfinishedInterrupted } from '../../src/db/investigationStore.js'
import { articleHtml, allowAllRobots, noWaiting, fakeGetHtml, gatedGetHtml, letEverythingThrough } from '../helpers.js'

// A tiny fake web: one article linking to two pages, and a second article with no links
const A_START = 'https://a.example/start'
const C_START = 'https://c.example/start'
const WEB = {
  [A_START]: articleHtml('A start', ['https://a.example/one', 'https://b.example/two']),
  'https://a.example/one': articleHtml('One'),
  'https://b.example/two': articleHtml('Two'),
  [C_START]: articleHtml('C start')
}

const fakeWeb = fakeGetHtml(WEB)

// A clock that only moves when the test moves it
function handClock (start = '2026-11-18T09:00:00Z') {
  let ms = Date.parse(start)
  const now = () => new Date(ms)
  now.advance = byMs => { ms += byMs }
  return now
}

// A clock for the database times that moves on a minute each time it's read
function minuteClock (start = '2026-11-18T09:00:00Z') {
  let minutes = 0
  return () => new Date(Date.parse(start) + 60_000 * minutes++)
}

async function newRunner (options = {}) {
  const db = await openDatabase(IN_MEMORY)
  const events = []
  const runner = createCrawlRunner({
    db,
    crawlOptions: { getHtml: fakeWeb, robots: allowAllRobots, rateLimiter: noWaiting },
    onEvent: event => events.push(event),
    ...options
  })
  return { db, runner, events }
}

// The parts of an investigation that don't depend on the clock
function withoutTimes ({ id, startedAt, finishedAt, ...rest }) {
  return rest
}

async function statusOf (db, id) {
  return (await loadCrawl(db, id)).investigation.status
}

test('a submitted crawl runs in the background and is saved just as crawl() returns it', async () => {
  const { db, runner, events } = await newRunner()

  const answer = await runner.submit({ url: A_START, depth: 1 })
  // Nothing else was running, so it started straight away
  assert.deepEqual(answer, { accepted: true, id: 1, status: 'running', queuePosition: null })

  await runner.idle()
  const saved = await loadCrawl(db, 1)
  const direct = await crawl(A_START, { maxDepth: 1, getHtml: fakeWeb, robots: allowAllRobots, rateLimiter: noWaiting })
  assert.deepEqual(saved.pages, direct.pages)
  assert.deepEqual(saved.links, direct.links)
  assert.deepEqual(withoutTimes(saved.investigation), withoutTimes(direct.investigation))
  assert.equal(saved.investigation.status, 'done')

  assert.deepEqual(events, [
    { type: 'started', id: 1, url: A_START },
    { type: 'finished', id: 1, status: 'done', pages: 3 }
  ])
  assert.equal(runner.progressOf(1), null, 'a finished crawl has no progress, its saved result says how it went')
  await closeDatabase(db)
})

test('crawls run one at a time, in the order they were submitted', async () => {
  const gate = gatedGetHtml(fakeWeb)
  const { db, runner, events } = await newRunner({ crawlOptions: { getHtml: gate.getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })

  const first = await runner.submit({ url: A_START, depth: 1 })
  const second = await runner.submit({ url: C_START, depth: 1 })
  const third = await runner.submit({ url: C_START, depth: 2 })
  assert.equal(first.status, 'running')
  assert.deepEqual(second, { accepted: true, id: 2, status: 'queued', queuePosition: 1 })
  assert.deepEqual(third, { accepted: true, id: 3, status: 'queued', queuePosition: 2 })

  // The first crawl's start page is being fetched; the others wait in line
  await gate.requested()
  assert.deepEqual([await statusOf(db, 1), await statusOf(db, 2), await statusOf(db, 3)], ['running', 'queued', 'queued'])
  assert.deepEqual(runner.progressOf(2), { queuePosition: 1, pagesFetched: 0, pagesWaiting: 0, maxPages: 25, elapsedMs: null })
  assert.deepEqual(runner.progressOf(3), { queuePosition: 2, pagesFetched: 0, pagesWaiting: 0, maxPages: 25, elapsedMs: null })

  await letEverythingThrough(gate, runner)

  assert.equal(gate.maxAtOnce, 1, 'never two requests at once, so never two crawls at once')
  assert.deepEqual(events.filter(event => event.type === 'started').map(event => event.id), [1, 2, 3])
  assert.deepEqual(events.map(event => event.type), ['started', 'finished', 'started', 'finished', 'started', 'finished'])
  assert.deepEqual((await listInvestigations(db)).map(summary => summary.status), ['done', 'done', 'done'])
  await closeDatabase(db)
})

test('progressOf follows the running crawl page by page, and the line moves up', async () => {
  const gate = gatedGetHtml(fakeWeb)
  const now = handClock()
  const { db, runner } = await newRunner({ now, crawlOptions: { getHtml: gate.getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })
  await runner.submit({ url: A_START, depth: 1 }) // starts at once, at 09:00:00
  await runner.submit({ url: C_START, depth: 1 })
  const running = (pagesFetched, pagesWaiting, elapsedMs) => ({ queuePosition: null, pagesFetched, pagesWaiting, maxPages: 25, elapsedMs })

  await gate.requested() // A's start page: the one page found so far
  now.advance(1500)
  assert.deepEqual(runner.progressOf(1), running(0, 1, 1500))

  gate.release()
  await gate.requested() // a.example/one: the start page is done and both its links
  //                        are waiting, the one being fetched included
  now.advance(1500)
  assert.deepEqual(runner.progressOf(1), running(1, 2, 3000))

  gate.release()
  await gate.requested() // b.example/two: two fetched, the last one waiting
  now.advance(1500)
  assert.deepEqual(runner.progressOf(1), running(2, 1, 4500))

  gate.release()
  await gate.requested() // C's start page: A is finished and C has moved up from
  //                        first in line to running, its time counted from now
  assert.equal(runner.progressOf(1), null)
  now.advance(200)
  assert.deepEqual(runner.progressOf(2), running(0, 1, 200))

  gate.release()
  await runner.idle()
  await closeDatabase(db)
})

test('a running crawl that hasn\'t reported yet counts its start page as the one page waiting', async () => {
  let letCrawlGo
  const held = new Promise(resolve => { letCrawlGo = resolve })
  // Holds back before crawl() starts, so it hasn't called onProgress yet
  const slowToStart = async (url, options) => {
    await held
    return crawl(url, options)
  }
  const { db, runner } = await newRunner({ now: handClock(), crawl: slowToStart })
  await runner.submit({ url: A_START, depth: 1 })

  assert.deepEqual(runner.progressOf(1), { queuePosition: null, pagesFetched: 0, pagesWaiting: 1, maxPages: 25, elapsedMs: 0 })
  letCrawlGo()
  await runner.idle()
  await closeDatabase(db)
})

test('a crawl shows as started when it leaves the line, not when it was submitted', async () => {
  const gate = gatedGetHtml(fakeWeb)
  const { db, runner } = await newRunner({ now: minuteClock(), crawlOptions: { getHtml: gate.getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })

  await runner.submit({ url: A_START, depth: 1 }) // saved 09:00, started 09:01
  await runner.submit({ url: C_START, depth: 1 }) // saved 09:02
  await gate.requested()
  assert.equal((await loadCrawl(db, 1)).investigation.startedAt, '2026-11-18T09:01:00.000Z')
  assert.equal((await loadCrawl(db, 2)).investigation.startedAt, '2026-11-18T09:02:00.000Z')

  for (let page = 0; page < 3; page++) {
    gate.release()
    await gate.requested()
  }
  // C's crawl has now started (09:03), long after it was submitted
  assert.equal((await loadCrawl(db, 2)).investigation.startedAt, '2026-11-18T09:03:00.000Z')
  gate.release()
  await runner.idle()
  await closeDatabase(db)
})

test('when the line is full, a submit is turned away and nothing is saved', async () => {
  const gate = gatedGetHtml(fakeWeb)
  const { db, runner } = await newRunner({ maxWaiting: 2, crawlOptions: { getHtml: gate.getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })
  assert.equal(RUNNER_LIMITS.maxWaiting, 5)

  await runner.submit({ url: A_START, depth: 1 }) // running: doesn't count
  await runner.submit({ url: C_START, depth: 1 })
  await runner.submit({ url: C_START, depth: 1 })
  const turnedAway = await runner.submit({ url: C_START, depth: 1 })

  assert.deepEqual(turnedAway, { accepted: false, reason: 'Too many investigations are waiting (2). Try again in a minute.' })
  assert.equal((await listInvestigations(db)).length, 3)

  // Once the line moves, there's room again
  gate.release()
  await gate.requested()
  gate.release()
  await gate.requested()
  gate.release()
  await gate.requested() // C's start page: the first one waiting is running now
  assert.equal((await runner.submit({ url: C_START, depth: 1 })).accepted, true)

  await letEverythingThrough(gate, runner)
  await closeDatabase(db)
})

test('two submits at the same moment can\'t both take the last spot in line', async () => {
  const gate = gatedGetHtml(fakeWeb)
  const { db, runner } = await newRunner({ maxWaiting: 1, crawlOptions: { getHtml: gate.getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })
  await runner.submit({ url: A_START, depth: 1 }) // running

  // Neither is awaited before the other starts, so both check for room at once
  const answers = await Promise.all([runner.submit({ url: C_START, depth: 1 }), runner.submit({ url: C_START, depth: 1 })])
  assert.deepEqual(answers.map(answer => answer.accepted), [true, false])
  assert.equal((await listInvestigations(db)).length, 2)

  await letEverythingThrough(gate, runner)
  await closeDatabase(db)
})

test('a crawl that throws is saved as failed with stop reason error, and the next crawl still runs', async () => {
  const failing = async (url, options) => {
    if (url === A_START) throw new Error('something broke inside the crawl')
    return crawl(url, options)
  }
  const { db, runner, events } = await newRunner({ crawl: failing, now: minuteClock() })

  await runner.submit({ url: A_START, depth: 1 })
  await runner.submit({ url: C_START, depth: 1 })
  await runner.idle()

  const broken = (await loadCrawl(db, 1))
  assert.equal(broken.investigation.status, 'failed')
  assert.equal(broken.investigation.stopReason, 'error')
  assert.ok(broken.investigation.finishedAt)
  assert.deepEqual(broken.pages, [])

  assert.equal(events[1].type, 'error')
  assert.equal(events[1].id, 1)
  assert.match(events[1].error.message, /something broke inside the crawl/)
  assert.equal(await statusOf(db, 2), 'done')
  await closeDatabase(db)
})

test('a crawl whose investigation was marked interrupted meanwhile isn\'t saved over it, and the line keeps moving', async () => {
  const gate = gatedGetHtml(fakeWeb)
  const { db, runner, events } = await newRunner({ crawlOptions: { getHtml: gate.getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })
  await runner.submit({ url: C_START, depth: 1 })
  await runner.submit({ url: C_START, depth: 1 })

  await gate.requested()
  await markUnfinishedInterrupted(db) // as if another server had started up on the same file
  gate.release()
  await runner.idle()

  // The first crawl finished, but finishCrawl refused to save it over the interrupted row
  const first = await loadCrawl(db, 1)
  assert.equal(first.investigation.stopReason, 'interrupted')
  assert.deepEqual(first.pages, [])
  // The second was interrupted while it waited, so it couldn't start; both were reported
  assert.equal((await loadCrawl(db, 2)).investigation.stopReason, 'interrupted')
  assert.deepEqual(events.map(event => `${event.type} ${event.id}`), ['started 1', 'error 1', 'error 2'])
  assert.match(events[1].error.message, /Can't finish investigation 1/)
  assert.match(events[2].error.message, /Can't start investigation 2/)
  await closeDatabase(db)
})

test('when the database itself fails, every error is reported and the runner still works through the line', async () => {
  const db = await openDatabase(IN_MEMORY)
  const events = []
  let breakDatabase
  const databaseBroken = new Promise(resolve => { breakDatabase = resolve })
  // The first crawl waits until told, then closes the database (so every write throws) and fails
  const closing = async () => {
    await databaseBroken
    await closeDatabase(db)
    throw new Error('crawl broke')
  }
  const runner = createCrawlRunner({ db, crawl: closing, onEvent: event => events.push(event) })

  await runner.submit({ url: A_START, depth: 1 })
  await runner.submit({ url: C_START, depth: 1 })
  breakDatabase()
  await runner.idle()

  assert.deepEqual(events.map(event => `${event.type} ${event.id}`), [
    'started 1',
    'error 1', // the crawl threw
    'error 1', // ...and marking it failed couldn't be saved
    'error 2', // the second couldn't be marked running
    'error 2' //  ...or failed
  ])
  assert.match(events[1].error.message, /crawl broke/)
  assert.match(events[2].error.message, /database is not open/i)
})

test('a log callback that throws doesn\'t stop the crawls', async () => {
  const { db, runner } = await newRunner({ onEvent: () => { throw new Error('logging broke') } })
  await runner.submit({ url: A_START, depth: 1 })
  await runner.submit({ url: C_START, depth: 1 })
  await runner.idle()
  assert.deepEqual((await listInvestigations(db)).map(summary => summary.status), ['done', 'done'])
  await closeDatabase(db)
})

test('every crawl gets the visitor\'s depth, the runner\'s limits and one shared rate limiter', async () => {
  const calls = []
  const recording = async (url, options) => {
    calls.push(options)
    return crawl(url, options)
  }
  const crawlOptions = { getHtml: fakeWeb, robots: allowAllRobots }
  const { db, runner } = await newRunner({ crawl: recording, crawlOptions, limits: { maxPages: 2, timeLimitMs: 5000 } })

  await runner.submit({ url: A_START, depth: 2 })
  await runner.submit({ url: C_START, depth: 1 })
  await runner.idle()

  assert.deepEqual(calls.map(({ maxDepth, maxPages, timeLimitMs }) => ({ maxDepth, maxPages, timeLimitMs })), [
    { maxDepth: 2, maxPages: 2, timeLimitMs: 5000 },
    { maxDepth: 1, maxPages: 2, timeLimitMs: 5000 }
  ])
  // No rate limiter was given, so the runner made one, and both crawls got that same one
  assert.equal(typeof calls[0].rateLimiter.wait, 'function')
  assert.equal(calls[0].rateLimiter, calls[1].rateLimiter)
  assert.equal(calls[0].robots, allowAllRobots)

  // The saved investigation has the limits too, and the cap stopped A's crawl
  const saved = await loadCrawl(db, 1)
  assert.deepEqual([saved.investigation.maxDepth, saved.investigation.maxPages, saved.investigation.timeLimitMs], [2, 2, 5000])
  assert.equal(saved.investigation.stopReason, 'pageCap')
  await closeDatabase(db)
})

test('progressOf knows nothing of ids it never ran, and idle() resolves at once with nothing to do', async () => {
  const { db, runner } = await newRunner()
  assert.equal(runner.progressOf(1), null)
  await runner.idle()
  assert.deepEqual(await listInvestigations(db), [])
  await closeDatabase(db)
})

test('a crawl submitted at any moment while the last one is finishing still runs', async () => {
  // The gap this guards against: the loop has seen an empty line but isn't marked
  // as stopped yet, and a submit landing then would think it's still running and
  // wait forever. Where that gap falls depends on how many steps (awaits) each
  // side takes, so this tries a submit at every step over the first 40.
  for (let steps = 0; steps < 40; steps++) {
    const db = await openDatabase(IN_MEMORY)
    let finishFirst
    const firstCanFinish = new Promise(resolve => { finishFirst = resolve })
    const held = async (url, options) => {
      if (url === A_START) await firstCanFinish
      return crawl(url, options)
    }
    const runner = createCrawlRunner({ db, crawl: held, crawlOptions: { getHtml: fakeWeb, robots: allowAllRobots, rateLimiter: noWaiting } })

    await runner.submit({ url: A_START, depth: 0 })
    finishFirst()
    for (let step = 0; step < steps; step++) await Promise.resolve()
    const { id } = await runner.submit({ url: C_START, depth: 0 })
    await runner.idle()

    assert.equal(await statusOf(db, id), 'done', `submitted ${steps} steps after the first crawl was let go`)
    await closeDatabase(db)
  }
})

test('stop() empties the line and turns away new crawls, while the running one carries on and is saved', async () => {
  const gate = gatedGetHtml(fakeWeb)
  const { db, runner, events } = await newRunner({ crawlOptions: { getHtml: gate.getHtml, robots: allowAllRobots, rateLimiter: noWaiting } })
  await runner.submit({ url: A_START, depth: 1 }) // running
  await runner.submit({ url: C_START, depth: 1 }) // waiting
  await gate.requested()

  runner.stop()

  assert.equal(runner.progressOf(2), null, 'the waiting crawl is out of the line')
  assert.deepEqual(await runner.submit({ url: C_START, depth: 1 }), {
    accepted: false, reason: 'The server is shutting down. Try again in a minute.'
  })
  assert.equal((await listInvestigations(db)).length, 2, 'nothing saved for the crawl turned away')

  await letEverythingThrough(gate, runner)
  assert.equal(await statusOf(db, 1), 'done', 'the running crawl finished and was saved')
  assert.equal(await statusOf(db, 2), 'queued', 'the one taken out of the line never ran: the server marks it')
  assert.deepEqual(events.filter(event => event.type === 'started').map(event => event.id), [1])

  assert.equal(await markUnfinishedInterrupted(db), 1)
  assert.equal((await loadCrawl(db, 2)).investigation.stopReason, 'interrupted')
  await closeDatabase(db)
})

test('a submit that was saving its row when stop() came is turned away, and its row is left for the server to mark', async () => {
  const { db, runner, events } = await newRunner()

  const submitting = runner.submit({ url: A_START, depth: 1 }) // runs up to its await: the row is saved
  runner.stop()
  assert.deepEqual(await submitting, { accepted: false, reason: 'The server is shutting down. Try again in a minute.' })

  await runner.idle()
  assert.deepEqual(events, [], 'its crawl never started')
  assert.equal(await statusOf(db, 1), 'queued')
  await closeDatabase(db)
})
