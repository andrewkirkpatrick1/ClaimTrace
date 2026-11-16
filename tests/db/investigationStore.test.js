import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, IN_MEMORY } from '../../src/db/database.js'
import { saveCrawl, loadCrawl, listInvestigations } from '../../src/db/investigationStore.js'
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
