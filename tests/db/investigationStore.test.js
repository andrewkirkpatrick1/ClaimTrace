import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, IN_MEMORY } from '../../src/db/database.js'
import { saveCrawl, loadCrawl, listInvestigations, addInvestigation, markRunning, finishCrawl, failInvestigation, markUnfinishedInterrupted } from '../../src/db/investigationStore.js'
import { createInvestigation, INVESTIGATION_STATUS, STOP_REASON } from '../../src/models/investigation.js'
import { crawl } from '../../src/crawl/crawler.js'
import { createFetchResult } from '../../src/fetch/httpClient.js'
import { crawlToJson } from '../../src/output/jsonWriter.js'
import { sampleCrawl, allowAllRobots, noWaiting } from '../helpers.js'

// The saveCrawl tests read the saved rows with plain SQL, to check what's in
// each column. The loadCrawl tests check that the same crawl comes back out.

const tempDirs = []
after(() => tempDirs.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })))

// A crawl whose start page answers 404: the investigation fails with one page and no links
async function failedCrawl () {
  const getHtml = async url => {
    const fetchResult = createFetchResult(url)
    fetchResult.statusCode = 404
    fetchResult.error = 'Response failed: 404 Not Found'
    return fetchResult
  }
  return crawl('https://a.example/missing', { getHtml, robots: allowAllRobots, rateLimiter: noWaiting })
}

// The loaded crawl without the investigation's id, which the original doesn't have
function withoutId ({ investigation: { id, ...investigation }, pages, links }) {
  return { investigation, pages, links }
}

// node:sqlite returns rows as objects with no prototype; spreading them into
// plain objects lets deepEqual compare them with ordinary ones
function rows (db, sql, ...params) {
  return db.prepare(sql).all(...params).map(row => ({ ...row }))
}

// The table names are our own, never user input, so building the SQL with them is safe
function countRows (db, table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n
}

function countAll (db) {
  return { investigations: countRows(db, 'investigations'), pages: countRows(db, 'pages'), links: countRows(db, 'links') }
}

// Each link with its two page ids turned back into urls
const LINKS_WITH_URLS = `
  SELECT source.url AS source, target.url AS target, links.link_text, links.context_sentence, links.is_internal
  FROM links
  JOIN pages AS source ON source.id = links.source_page_id
  JOIN pages AS target ON target.id = links.target_page_id
  WHERE source.investigation_id = ?
  ORDER BY links.id`

test('saves one row per investigation, page and link, and returns the new id', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()

  assert.equal(await saveCrawl(db, result), 1)
  assert.deepEqual(countAll(db), { investigations: 1, pages: 5, links: 4 })

  assert.equal(await saveCrawl(db, result), 2)
  assert.deepEqual(countAll(db), { investigations: 2, pages: 10, links: 8 })
  await closeDatabase(db)
})

test('each investigation field goes in its own column', async () => {
  const db = await openDatabase(IN_MEMORY)
  const { investigation } = await sampleCrawl()
  const id = await saveCrawl(db, { investigation, pages: [], links: [] })

  assert.deepEqual(rows(db, 'SELECT * FROM investigations WHERE id = ?', id), [{
    id,
    start_url: investigation.startUrl,
    max_depth: investigation.maxDepth,
    max_pages: investigation.maxPages,
    time_limit_ms: investigation.timeLimitMs,
    status: investigation.status,
    started_at: investigation.startedAt,
    finished_at: investigation.finishedAt,
    pages_fetched: investigation.pagesFetched,
    unfollowed: investigation.unfollowed,
    waited_ms: investigation.waitedMs,
    stop_reason: investigation.stopReason
  }])
  await closeDatabase(db)
})

test('pages are saved in visit order with every field, unknown values staying null', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()
  const id = await saveCrawl(db, result)

  const saved = rows(db, 'SELECT * FROM pages WHERE investigation_id = ? ORDER BY id', id)
  assert.deepEqual(saved.map(({ id: pageId, ...row }) => row), result.pages.map(page => ({
    investigation_id: id,
    url: page.url,
    requested_url: page.requestedUrl,
    depth: page.depth,
    fetch_status: page.fetchStatus,
    status_code: page.statusCode,
    error: page.error,
    title: page.title,
    title_source: page.titleSource,
    site_name: page.siteName,
    author: page.author,
    date: page.date,
    date_source: page.dateSource
  })))

  // The x.com page wasn't fetched: no status code and nothing from the page
  const outOfScope = saved.find(row => row.fetch_status === 'outOfScope')
  assert.equal(outOfScope.status_code, null)
  assert.equal(outOfScope.title, null)
  await closeDatabase(db)
})

test('links point at the right pages, with is_internal 1 for the same site and 0 for another', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()
  const id = await saveCrawl(db, result)

  assert.deepEqual(rows(db, LINKS_WITH_URLS, id), result.links.map(link => ({
    source: link.source,
    target: link.target,
    link_text: link.linkText,
    context_sentence: link.contextSentence,
    is_internal: link.isInternal ? 1 : 0
  })))
  assert.deepEqual(rows(db, LINKS_WITH_URLS, id).map(row => row.is_internal), [0, 0, 0, 1])
  await closeDatabase(db)
})

test('two crawls that found the same urls each get their own pages, and their links stay inside their crawl', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()
  const first = await saveCrawl(db, result)
  const second = await saveCrawl(db, result)

  const startRows = rows(db, 'SELECT id, investigation_id FROM pages WHERE url = ? ORDER BY id', 'https://a.example/start')
  assert.deepEqual(startRows.map(row => row.investigation_id), [first, second])

  // No link joins a page of one investigation to a page of another
  const crossing = db.prepare(`
    SELECT COUNT(*) AS n FROM links
    JOIN pages AS source ON source.id = links.source_page_id
    JOIN pages AS target ON target.id = links.target_page_id
    WHERE source.investigation_id != target.investigation_id`).get().n
  assert.equal(crossing, 0)
  assert.equal(rows(db, LINKS_WITH_URLS, second).length, 4)
  await closeDatabase(db)
})

test('a failed crawl is saved too', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await failedCrawl()
  assert.equal(result.investigation.status, 'failed')

  const id = await saveCrawl(db, result)
  assert.deepEqual(countAll(db), { investigations: 1, pages: 1, links: 0 })
  assert.deepEqual(rows(db, 'SELECT status FROM investigations WHERE id = ?', id), [{ status: 'failed' }])
  await closeDatabase(db)
})

test('a link to a url that is not one of the pages saves nothing of that crawl', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()
  await saveCrawl(db, result)

  const broken = { ...result, links: [...result.links, { ...result.links[0], target: 'https://nowhere.example/page' }] }
  await assert.rejects(saveCrawl(db, broken),
    /Can't save the link https:\/\/a\.example\/start -> https:\/\/nowhere\.example\/page: https:\/\/nowhere\.example\/page isn't one of the crawl's pages/)

  // The investigation and pages written before the bad link were rolled back; the first crawl is untouched
  assert.deepEqual(countAll(db), { investigations: 1, pages: 5, links: 4 })
  await closeDatabase(db)
})

test('anything the tables refuse saves nothing of that crawl', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()

  const repeatedPage = { ...result, pages: [...result.pages, result.pages[2]] }
  await assert.rejects(saveCrawl(db, repeatedPage), /UNIQUE constraint failed: pages.investigation_id, pages.url/)

  const missingUrl = { ...result, pages: [...result.pages, { ...result.pages[2], url: null }] }
  await assert.rejects(saveCrawl(db, missingUrl), /NOT NULL constraint failed: pages.url/)

  assert.deepEqual(countAll(db), { investigations: 0, pages: 0, links: 0 })
  await closeDatabase(db)
})

test('a field the database has no column for is refused instead of dropped', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()
  const withNewField = { ...result, pages: [{ ...result.pages[0], language: 'en' }, ...result.pages.slice(1)] }

  await assert.rejects(saveCrawl(db, withNewField), /Unknown named parameter 'language'/)
  assert.deepEqual(countAll(db), { investigations: 0, pages: 0, links: 0 })
  await closeDatabase(db)
})

test('a saved crawl reads back exactly as it was, after the database is closed and opened again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimtrace-store-'))
  tempDirs.push(dir)
  const filePath = path.join(dir, 'claimtrace.db')
  const result = await sampleCrawl()

  const db = await openDatabase(filePath)
  const id = await saveCrawl(db, result)
  await closeDatabase(db)

  // Like the program starting again: a new connection to the same file
  const reopened = await openDatabase(filePath)
  const loaded = await loadCrawl(reopened, id)
  await closeDatabase(reopened)

  // deepEqual also checks loaded.investigation is an ordinary object, not a bare database row
  assert.deepEqual(loaded.investigation, { id, ...result.investigation })
  assert.deepEqual(withoutId(loaded), result)
  // Same fields in the same order, so it writes out as exactly the same JSON as --json
  assert.equal(crawlToJson(withoutId(loaded)), crawlToJson(result))
})

test('every value reads back: filled-in fields, null fields and a running investigation', async () => {
  const db = await openDatabase(IN_MEMORY)
  const sample = await sampleCrawl()

  // Not a realistic page, just every column holding a value
  const everythingFilled = {
    ...sample.pages[2],
    requestedUrl: 'https://b.example/old-address-of-story',
    error: 'An error message',
    author: 'Jane Doe',
    date: '2026-10-08T21:42:00.000Z',
    dateSource: 'schema:datePublished'
  }
  assert.ok(Object.values(everythingFilled).every(value => value !== null))
  const nothingKnown = sample.pages[1] // the x.com page: never fetched
  assert.equal(nothingKnown.title, null)

  const result = {
    investigation: { ...sample.investigation, status: 'running', finishedAt: null, stopReason: null },
    pages: [sample.pages[0], everythingFilled, nothingKnown],
    links: [sample.links[0], sample.links[2]] // start -> story, start -> x.com
  }

  const loaded = await loadCrawl(db, await saveCrawl(db, result))
  assert.deepEqual(withoutId(loaded), result)
  await closeDatabase(db)
})

test('loading one investigation brings back only its own pages and links', async () => {
  const db = await openDatabase(IN_MEMORY)
  const sample = await sampleCrawl()
  const failed = await failedCrawl()

  const first = await saveCrawl(db, sample)
  const second = await saveCrawl(db, failed)
  const third = await saveCrawl(db, sample)

  assert.deepEqual(withoutId(await loadCrawl(db, second)), failed)
  assert.deepEqual(withoutId(await loadCrawl(db, third)), sample)
  assert.deepEqual(withoutId(await loadCrawl(db, first)), sample)
  await closeDatabase(db)
})

test('loading an id that was never saved gives null', async () => {
  const db = await openDatabase(IN_MEMORY)
  await saveCrawl(db, await sampleCrawl())

  assert.equal(await loadCrawl(db, 2), null)
  assert.equal(await loadCrawl(db, 'not a number'), null)
  await closeDatabase(db)
})

test('listInvestigations sums up each investigation, newest first', async () => {
  const db = await openDatabase(IN_MEMORY)
  assert.deepEqual(await listInvestigations(db), [])

  const sample = await sampleCrawl()
  const failed = await failedCrawl()
  const startedAt = time => ({ ...sample.investigation, startedAt: time })

  const a = await saveCrawl(db, { ...sample, investigation: startedAt('2026-11-10T09:00:00.000Z') })
  const b = await saveCrawl(db, { ...failed, investigation: { ...failed.investigation, startedAt: '2026-11-01T09:00:00.000Z' } })
  const c = await saveCrawl(db, { ...sample, investigation: startedAt('2026-11-10T09:00:00.000Z') }) // same time as a

  assert.deepEqual(await listInvestigations(db), [
    // c and a started at the same time: the one saved later comes first
    { id: c, startUrl: 'https://a.example/start', title: 'Start', status: 'done', startedAt: '2026-11-10T09:00:00.000Z', maxDepth: 1, pageCount: 5 },
    { id: a, startUrl: 'https://a.example/start', title: 'Start', status: 'done', startedAt: '2026-11-10T09:00:00.000Z', maxDepth: 1, pageCount: 5 },
    // The failed crawl's start page was never read, so it has no title
    { id: b, startUrl: 'https://a.example/missing', title: null, status: 'failed', startedAt: '2026-11-01T09:00:00.000Z', maxDepth: 2, pageCount: 1 }
  ])
  await closeDatabase(db)
})

test('listInvestigations still lists an investigation with no pages, counting 0', async () => {
  const db = await openDatabase(IN_MEMORY)
  const { investigation } = await sampleCrawl()
  const id = await saveCrawl(db, { investigation, pages: [], links: [] })

  const [summary] = await listInvestigations(db)
  assert.equal(summary.id, id)
  assert.equal(summary.pageCount, 0)
  assert.equal(summary.title, null)
  await closeDatabase(db)
})


/*************************************************************
A crawl saved in two parts (the server): addInvestigation when it's
asked for, finishCrawl when it's done, markUnfinishedInterrupted
when the server starts again.
*************************************************************/

// The investigation a server saves when a crawl is asked for: no results yet
function waitingInvestigation ({ status = INVESTIGATION_STATUS.QUEUED, startUrl = 'https://a.example/start', now = new Date('2026-11-17T09:00:00Z') } = {}) {
  return createInvestigation({ startUrl, maxDepth: 1, maxPages: 25, timeLimitMs: 90_000, status, now })
}

function statusOf (db, id) {
  return rows(db, 'SELECT status, finished_at, stop_reason FROM investigations WHERE id = ?', id)[0]
}

test('addInvestigation saves just the investigation, which loads back with no pages or links', async () => {
  const db = await openDatabase(IN_MEMORY)
  const investigation = waitingInvestigation()

  const id = await addInvestigation(db, investigation)
  assert.equal(id, 1)
  assert.deepEqual(countAll(db), { investigations: 1, pages: 0, links: 0 })
  assert.deepEqual(await loadCrawl(db, id), { investigation: { id, ...investigation }, pages: [], links: [] })

  // It shows in the list too, with no title yet
  const [summary] = await listInvestigations(db)
  assert.deepEqual({ status: summary.status, pageCount: summary.pageCount, title: summary.title }, { status: 'queued', pageCount: 0, title: null })
  await closeDatabase(db)
})

test('addInvestigation refuses a field the database has no column for', async () => {
  const db = await openDatabase(IN_MEMORY)
  await assert.rejects(addInvestigation(db, { ...waitingInvestigation(), queuePosition: 1 }), /Unknown named parameter 'queuePosition'/)
  assert.deepEqual(countAll(db), { investigations: 0, pages: 0, links: 0 })
  await closeDatabase(db)
})

test('addInvestigation then finishCrawl saves exactly what saveCrawl does', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()

  for (const status of [INVESTIGATION_STATUS.QUEUED, INVESTIGATION_STATUS.RUNNING]) {
    const id = await addInvestigation(db, waitingInvestigation({ status }))
    await finishCrawl(db, id, result)
    // Every column comes from the crawl's own investigation, started_at included
    assert.deepEqual(withoutId(await loadCrawl(db, id)), result, status)
    assert.equal(crawlToJson(withoutId(await loadCrawl(db, id))), crawlToJson(result), status)
  }

  const saved = await saveCrawl(db, result)
  assert.deepEqual(withoutId(await loadCrawl(db, saved)), withoutId(await loadCrawl(db, 1)))
  assert.deepEqual(countAll(db), { investigations: 3, pages: 15, links: 12 })
  await closeDatabase(db)
})

test('finishCrawl only touches its own investigation, even if the result carries another id', async () => {
  const db = await openDatabase(IN_MEMORY)
  const first = await addInvestigation(db, waitingInvestigation())
  const second = await addInvestigation(db, waitingInvestigation())
  const result = await sampleCrawl()

  await finishCrawl(db, second, { ...result, investigation: { id: first, ...result.investigation } })
  assert.equal(statusOf(db, first).status, 'queued')
  assert.equal(statusOf(db, second).status, 'done')
  assert.equal((await loadCrawl(db, first)).pages.length, 0)
  assert.equal((await loadCrawl(db, second)).pages.length, 5)
  await closeDatabase(db)
})

test('finishCrawl refuses an unknown id or a finished investigation, and saves nothing', async () => {
  const db = await openDatabase(IN_MEMORY)
  const result = await sampleCrawl()
  const done = await saveCrawl(db, result)
  const failed = await saveCrawl(db, await failedCrawl())
  const before = countAll(db)

  for (const id of [99, done, failed]) {
    await assert.rejects(finishCrawl(db, id, result), new RegExp(`Can't finish investigation ${id}: there's no unfinished investigation with that id`))
  }
  assert.deepEqual(countAll(db), before)
  assert.equal(statusOf(db, failed).status, 'failed')
  await closeDatabase(db)
})

test('if finishCrawl fails partway, the investigation stays unfinished with no pages', async () => {
  const db = await openDatabase(IN_MEMORY)
  const id = await addInvestigation(db, waitingInvestigation())
  const result = await sampleCrawl()
  const broken = { ...result, links: [...result.links, { ...result.links[0], target: 'https://nowhere.example/page' }] }

  await assert.rejects(finishCrawl(db, id, broken), /https:\/\/nowhere\.example\/page isn't one of the crawl's pages/)

  // The UPDATE was rolled back along with the pages, so it can still be finished
  assert.deepEqual(statusOf(db, id), { status: 'queued', finished_at: null, stop_reason: null })
  assert.deepEqual(countAll(db), { investigations: 1, pages: 0, links: 0 })
  await finishCrawl(db, id, result)
  assert.deepEqual(withoutId(await loadCrawl(db, id)), result)
  await closeDatabase(db)
})

test('markUnfinishedInterrupted fails every queued and running investigation, and leaves finished ones alone', async () => {
  const db = await openDatabase(IN_MEMORY)
  const done = await saveCrawl(db, await sampleCrawl())
  const failed = await saveCrawl(db, await failedCrawl())
  const queued = await addInvestigation(db, waitingInvestigation({ status: INVESTIGATION_STATUS.QUEUED }))
  const running = await addInvestigation(db, waitingInvestigation({ status: INVESTIGATION_STATUS.RUNNING }))
  const before = { done: statusOf(db, done), failed: statusOf(db, failed) }

  const now = new Date('2026-11-17T10:00:00Z')
  assert.equal(await markUnfinishedInterrupted(db, { now }), 2)

  for (const id of [queued, running]) {
    assert.deepEqual(statusOf(db, id), { status: 'failed', finished_at: '2026-11-17T10:00:00.000Z', stop_reason: 'interrupted' })
  }
  assert.deepEqual({ done: statusOf(db, done), failed: statusOf(db, failed) }, before)

  // Nothing left to mark, and an interrupted crawl can't be finished afterwards
  assert.equal(await markUnfinishedInterrupted(db), 0)
  await assert.rejects(finishCrawl(db, running, await sampleCrawl()), /no unfinished investigation with that id/)
  await closeDatabase(db)
})

test('markRunning starts a queued investigation, with started_at set to when it started', async () => {
  const db = await openDatabase(IN_MEMORY)
  const id = await addInvestigation(db, waitingInvestigation({ now: new Date('2026-11-18T09:00:00Z') }))

  await markRunning(db, id, { now: new Date('2026-11-18T09:00:30Z') })
  assert.deepEqual(rows(db, 'SELECT status, started_at, finished_at FROM investigations WHERE id = ?', id),
    [{ status: 'running', started_at: '2026-11-18T09:00:30.000Z', finished_at: null }])
  await closeDatabase(db)
})

test('markRunning refuses an investigation that isn\'t queued', async () => {
  const db = await openDatabase(IN_MEMORY)
  const running = await addInvestigation(db, waitingInvestigation({ status: INVESTIGATION_STATUS.RUNNING }))
  const done = await saveCrawl(db, await sampleCrawl())

  for (const id of [99, running, done]) {
    await assert.rejects(markRunning(db, id), new RegExp(`Can't start investigation ${id}: there's no queued investigation with that id`))
  }
  assert.equal(statusOf(db, done).status, 'done')
  await closeDatabase(db)
})

test('failInvestigation fails one queued or running investigation and says so', async () => {
  const db = await openDatabase(IN_MEMORY)
  const queued = await addInvestigation(db, waitingInvestigation())
  const running = await addInvestigation(db, waitingInvestigation({ status: INVESTIGATION_STATUS.RUNNING }))
  const other = await addInvestigation(db, waitingInvestigation())
  const now = new Date('2026-11-18T09:01:00Z')

  assert.equal(await failInvestigation(db, queued, { stopReason: STOP_REASON.ERROR, now }), true)
  assert.equal(await failInvestigation(db, running, { stopReason: STOP_REASON.ERROR, now }), true)
  for (const id of [queued, running]) {
    assert.deepEqual(statusOf(db, id), { status: 'failed', finished_at: '2026-11-18T09:01:00.000Z', stop_reason: 'error' })
  }
  assert.equal(statusOf(db, other).status, 'queued', 'only the one asked for')
  await closeDatabase(db)
})

test('failInvestigation leaves a finished investigation alone and answers false instead of throwing', async () => {
  const db = await openDatabase(IN_MEMORY)
  const done = await saveCrawl(db, await sampleCrawl())
  const interrupted = await addInvestigation(db, waitingInvestigation())
  await markUnfinishedInterrupted(db, { now: new Date('2026-11-18T09:00:00Z') })
  const before = { done: statusOf(db, done), interrupted: statusOf(db, interrupted) }

  for (const id of [done, interrupted, 99]) {
    assert.equal(await failInvestigation(db, id, { stopReason: STOP_REASON.ERROR }), false, String(id))
  }
  assert.deepEqual({ done: statusOf(db, done), interrupted: statusOf(db, interrupted) }, before)
  await closeDatabase(db)
})
