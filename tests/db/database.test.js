import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { openDatabase, closeDatabase, inTransaction, databasePath, DEFAULT_DATABASE_PATH, SCHEMA_VERSION, IN_MEMORY, BUSY_TIMEOUT_MS } from '../../src/db/database.js'
import { fileURLToPath } from 'node:url'

// These tests write rows with plain SQL, to check the tables' rules on their
// own. Saving whole crawls (saveCrawl) is tested in its own file.

const tempDirs = []
after(() => tempDirs.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })))

// A path inside a new temporary folder, e.g. tempPath('claimtrace.db')
function tempPath (...parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimtrace-db-'))
  tempDirs.push(dir)
  return path.join(dir, ...parts)
}

function addInvestigation (db, startUrl = 'https://a.example/start') {
  return db.prepare(`
    INSERT INTO investigations (start_url, max_depth, max_pages, time_limit_ms, status, started_at,
                                finished_at, pages_fetched, unfollowed, waited_ms, stop_reason)
    VALUES (?, 2, 25, 90000, 'done', '2026-11-16T01:05:09.148Z', '2026-11-16T01:05:11.347Z', 1, 0, 0, 'complete')
  `).run(startUrl).lastInsertRowid
}

function addPage (db, investigationId, url, { depth = 0 } = {}) {
  return db.prepare(`
    INSERT INTO pages (investigation_id, url, requested_url, depth, fetch_status)
    VALUES (?, ?, ?, ?, 'ok')
  `).run(investigationId, url, url, depth).lastInsertRowid
}

function addLink (db, sourcePageId, targetPageId, { isInternal = 0 } = {}) {
  return db.prepare(`
    INSERT INTO links (source_page_id, target_page_id, link_text, context_sentence, is_internal)
    VALUES (?, ?, 'link text', 'The sentence around it.', ?)
  `).run(sourcePageId, targetPageId, isInternal).lastInsertRowid
}

// The table names are our own, never user input, so building the SQL with them is safe
function countRows (db, table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n
}

function tableNames (db) {
  return db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(row => row.name)
}

function schemaVersion (db) {
  return db.prepare('PRAGMA user_version').get().user_version
}

// An investigation with two pages and a link between them
function addSmallCrawl (db, startUrl) {
  const investigationId = addInvestigation(db, startUrl)
  const start = addPage(db, investigationId, startUrl)
  const source = addPage(db, investigationId, `${startUrl}/source`, { depth: 1 })
  addLink(db, start, source)
  return investigationId
}

test('creates the file and its folders, and what was saved is still there after reopening', async () => {
  const filePath = tempPath('folder', 'inside', 'claimtrace.db')

  const db = await openDatabase(filePath)
  addInvestigation(db, 'https://a.example/saved')
  await closeDatabase(db)
  assert.ok(fs.existsSync(filePath))

  // Like the program starting again: a new connection to the same file
  const reopened = await openDatabase(filePath)
  assert.equal(schemaVersion(reopened), SCHEMA_VERSION)
  assert.deepEqual(
    reopened.prepare('SELECT start_url FROM investigations').all().map(row => row.start_url),
    ['https://a.example/saved']
  )
  await closeDatabase(reopened)
})

test('a new database gets the three tables, the index and the schema version', async () => {
  const db = await openDatabase(IN_MEMORY)

  assert.deepEqual(tableNames(db), ['investigations', 'links', 'pages'])
  const indexes = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'links'").all()
  assert.ok(indexes.some(index => index.name === 'links_by_target'))
  assert.equal(schemaVersion(db), 1)
  await closeDatabase(db)
})

// Starts another program that opens filePath, starts a write (which locks the
// database for writing) and keeps it going for holdMs before finishing it.
// Resolves once the lock is held, with { finished }: a promise for the program
// ending. (Wrapped in an object because an async function that returns a promise
// would wait for that promise too.)
async function holdWriteLock (filePath, holdMs) {
  const script = `
    import { DatabaseSync } from 'node:sqlite'
    const db = new DatabaseSync(${JSON.stringify(filePath)})
    db.exec('BEGIN IMMEDIATE') // takes the write lock now, not at the first write
    console.log('locked')
    setTimeout(() => { db.exec('COMMIT'); db.close() }, ${holdMs})`
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script])
  const finished = new Promise(resolve => child.on('close', resolve))
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve)
    child.once('close', code => reject(new Error(`the locking program ended early (exit ${code})`)))
  })
  return { finished }
}

test('a write waits for another program\'s write to finish instead of failing at once', async () => {
  const filePath = tempPath('claimtrace.db')
  const db = await openDatabase(filePath)
  assert.equal(BUSY_TIMEOUT_MS, 5000)

  const { finished } = await holdWriteLock(filePath, 300)
  const startedAt = Date.now()
  addInvestigation(db) // node:sqlite is synchronous: this blocks until the other program lets go
  assert.ok(Date.now() - startedAt >= 200, 'the write waited for the lock')
  assert.equal(countRows(db, 'investigations'), 1)

  assert.equal(await finished, 0)
  await closeDatabase(db)
})

test('refuses a database made for a different schema version', async () => {
  const filePath = tempPath('claimtrace.db')
  const db = await openDatabase(filePath)
  db.exec('PRAGMA user_version = 2')
  await closeDatabase(db)

  await assert.rejects(openDatabase(filePath), /uses schema version 2, but this version of ClaimTrace expects version 1/)
})

test('if creating the tables fails, nothing is kept and the next open starts again', async () => {
  const filePath = tempPath('claimtrace.db')
  const brokenSchema = tempPath('broken.sql')
  // The first statement works, the second doesn't
  fs.writeFileSync(brokenSchema, 'CREATE TABLE investigations (id INTEGER PRIMARY KEY) STRICT;\nTHIS IS NOT SQL;\n')

  await assert.rejects(openDatabase(filePath, { schemaFile: brokenSchema }), /syntax error/)

  // Looking at the file directly: the first table was rolled back and the version is still 0
  const raw = new DatabaseSync(filePath)
  assert.deepEqual(tableNames(raw), [])
  assert.equal(schemaVersion(raw), 0)
  raw.close()

  const db = await openDatabase(filePath)
  assert.deepEqual(tableNames(db), ['investigations', 'links', 'pages'])
  await closeDatabase(db)
})

test('a page must belong to a saved investigation', async () => {
  const db = await openDatabase(IN_MEMORY)
  assert.throws(() => addPage(db, 99, 'https://a.example/start'), /FOREIGN KEY constraint failed/)
  await closeDatabase(db)
})

test('a link must join two saved pages', async () => {
  const db = await openDatabase(IN_MEMORY)
  const page = addPage(db, addInvestigation(db), 'https://a.example/start')

  assert.throws(() => addLink(db, page, 99), /FOREIGN KEY constraint failed/)
  assert.throws(() => addLink(db, 99, page), /FOREIGN KEY constraint failed/)
  assert.equal(countRows(db, 'links'), 0)
  await closeDatabase(db)
})

test('deleting an investigation deletes its pages and their links, and nothing else', async () => {
  const db = await openDatabase(IN_MEMORY)
  const first = addSmallCrawl(db, 'https://a.example/first')
  const second = addSmallCrawl(db, 'https://b.example/second')

  db.prepare('DELETE FROM investigations WHERE id = ?').run(first)

  assert.equal(countRows(db, 'investigations'), 1)
  assert.deepEqual(
    db.prepare('SELECT DISTINCT investigation_id FROM pages').all().map(row => row.investigation_id),
    [second]
  )
  assert.equal(countRows(db, 'pages'), 2)
  assert.equal(countRows(db, 'links'), 1)
  await closeDatabase(db)
})

test('a url is saved once per investigation, but two investigations can both have it', async () => {
  const db = await openDatabase(IN_MEMORY)
  const first = addInvestigation(db)
  const second = addInvestigation(db)
  const url = 'https://c.example/shared-source'

  addPage(db, first, url)
  assert.throws(() => addPage(db, first, url), /UNIQUE constraint failed: pages.investigation_id, pages.url/)
  addPage(db, second, url)

  assert.equal(countRows(db, 'pages'), 2)
  await closeDatabase(db)
})

test('each source -> target pair is saved once, and a page cannot link to itself', async () => {
  const db = await openDatabase(IN_MEMORY)
  const investigation = addInvestigation(db)
  const a = addPage(db, investigation, 'https://a.example/a')
  const b = addPage(db, investigation, 'https://a.example/b')

  addLink(db, a, b)
  assert.throws(() => addLink(db, a, b), /UNIQUE constraint failed: links.source_page_id, links.target_page_id/)
  addLink(db, b, a) // the other direction is a different link
  assert.throws(() => addLink(db, a, a), /CHECK constraint failed/)

  assert.equal(countRows(db, 'links'), 2)
  await closeDatabase(db)
})

test('values must have the right type, and only unknown-able fields can be null', async () => {
  const db = await openDatabase(IN_MEMORY)
  const investigation = addInvestigation(db)
  const a = addPage(db, investigation, 'https://a.example/a')
  const b = addPage(db, investigation, 'https://a.example/b')

  // STRICT: text in an INTEGER column is refused instead of stored
  assert.throws(() => addPage(db, investigation, 'https://a.example/c', { depth: 'two' }), /cannot store TEXT value in INTEGER column pages.depth/)
  // isInternal is 1 or 0
  assert.throws(() => addLink(db, a, b, { isInternal: 2 }), /CHECK constraint failed/)
  // Every page has a url...
  assert.throws(() => addPage(db, investigation, null), /NOT NULL constraint failed: pages.url/)
  // ...but its title and date can be unknown
  const row = db.prepare('SELECT title, date FROM pages WHERE id = ?').get(a)
  assert.deepEqual({ ...row }, { title: null, date: null })
  await closeDatabase(db)
})

test('inTransaction keeps everything work writes, and returns what work returns', async () => {
  const db = await openDatabase(IN_MEMORY)

  const id = inTransaction(db, () => {
    const investigationId = addInvestigation(db)
    addPage(db, investigationId, 'https://a.example/start')
    return investigationId
  })

  assert.equal(id, 1)
  assert.equal(countRows(db, 'pages'), 1)
  await closeDatabase(db)
})

test('inTransaction keeps nothing when work throws, and passes the error on', async () => {
  const db = await openDatabase(IN_MEMORY)

  assert.throws(() => inTransaction(db, () => {
    addInvestigation(db)
    throw new Error('something went wrong')
  }), /something went wrong/)

  assert.equal(countRows(db, 'investigations'), 0)
  await closeDatabase(db)
})

test('inTransaction refuses async work and keeps nothing', async () => {
  const db = await openDatabase(IN_MEMORY)

  assert.throws(() => inTransaction(db, async () => {
    addInvestigation(db)
  }), /work must be synchronous/)

  assert.equal(countRows(db, 'investigations'), 0)
  await closeDatabase(db)
})

test('databasePath is CLAIMTRACE_DB when it\'s set, otherwise data/claimtrace.db in the project', () => {
  const projectRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  assert.equal(DEFAULT_DATABASE_PATH, path.join(projectRoot, 'data', 'claimtrace.db'))

  assert.equal(databasePath({ CLAIMTRACE_DB: '/tmp/somewhere/test.db' }), '/tmp/somewhere/test.db')
  assert.equal(databasePath({}), DEFAULT_DATABASE_PATH)
  assert.equal(databasePath({ CLAIMTRACE_DB: '' }), DEFAULT_DATABASE_PATH)
})
