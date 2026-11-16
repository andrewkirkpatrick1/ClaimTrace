import { inTransaction } from './database.js'

/*************************************************************
Investigation store
Saves crawl results to the database and reads them back. A crawl
result is what crawl() returns:

  { investigation, pages, links }

In the database it becomes one investigations row, one pages row per
page and one links row per link (tables in schema.sql).

The SQL uses named parameters (:startUrl) rather than ?, so each
value visibly goes with its column. node:sqlite matches them to the
object's keys:
  - a key the SQL doesn't name is an error ("Unknown named
    parameter"), so a field added to a model but not to the database
    fails loudly instead of being dropped
  - a name the object doesn't have (say, a field removed from a
    model) is stored as NULL without any error; the round-trip test
    (save, load, compare) is what catches that
  A name misspelled in the SQL is caught by the first rule, since the
  object's correctly spelled key is then one the SQL doesn't name.
*************************************************************/

const INSERT_INVESTIGATION = `
  INSERT INTO investigations (start_url, max_depth, max_pages, time_limit_ms, status, started_at,
                              finished_at, pages_fetched, unfollowed, waited_ms, stop_reason)
  VALUES (:startUrl, :maxDepth, :maxPages, :timeLimitMs, :status, :startedAt,
          :finishedAt, :pagesFetched, :unfollowed, :waitedMs, :stopReason)`

const INSERT_PAGE = `
  INSERT INTO pages (investigation_id, url, requested_url, depth, fetch_status, status_code, error,
                     title, title_source, site_name, author, date, date_source)
  VALUES (:investigationId, :url, :requestedUrl, :depth, :fetchStatus, :statusCode, :error,
          :title, :titleSource, :siteName, :author, :date, :dateSource)`

const INSERT_LINK = `
  INSERT INTO links (source_page_id, target_page_id, link_text, context_sentence, is_internal)
  VALUES (:sourcePageId, :targetPageId, :linkText, :contextSentence, :isInternal)`

/*************************************************************
saveCrawl(db, { investigation, pages, links })
Functionality: Saves a whole crawl in one transaction, so it's saved
  completely or not at all.
  1. Inserts the investigation; SQLite picks its id
  2. Inserts each page with that investigation id, in visit order,
     remembering each page's new id by its url
  3. Inserts each link, turning its source and target urls into
     those page ids

  Links only ever point at this crawl's own pages: the url -> id
  lookup holds nothing else. A link whose url isn't one of the pages
  throws (the crawler never makes one), and so does anything the
  tables refuse; either way nothing is saved.

IN:  db     - database handle from openDatabase
     result - crawl result from crawl()
OUT: the new investigation's id (a number)
*************************************************************/
export async function saveCrawl (db, { investigation, pages, links }) {
  // Prepared once here, then run for each row: SQLite reads and checks the SQL
  // once, and the values are sent separately so they're never read as SQL
  const insertInvestigation = db.prepare(INSERT_INVESTIGATION)
  const insertPage = db.prepare(INSERT_PAGE)
  const insertLink = db.prepare(INSERT_LINK)

  return inTransaction(db, () => {
    const investigationId = insertInvestigation.run(investigation).lastInsertRowid

    const pageIds = new Map() // url -> id of its new pages row
    for (const page of pages) {
      pageIds.set(page.url, insertPage.run({ investigationId, ...page }).lastInsertRowid)
    }

    const pageIdOf = (url, link) => {
      if (!pageIds.has(url)) {
        throw new Error(`Can't save the link ${link.source} -> ${link.target}: ${url} isn't one of the crawl's pages`)
      }
      return pageIds.get(url)
    }

    for (const link of links) {
      insertLink.run({
        sourcePageId: pageIdOf(link.source, link),
        targetPageId: pageIdOf(link.target, link),
        linkText: link.linkText,
        contextSentence: link.contextSentence,
        isInternal: link.isInternal ? 1 : 0 // SQLite has no true/false (see schema.sql)
      })
    }

    return investigationId
  })
}

// Reading back: AS renames each snake_case column to the models' camelCase
// field, and the columns are listed in the models' field order, so a loaded
// crawl turns into exactly the same JSON as the one crawl() returned.

const SELECT_INVESTIGATION = `
  SELECT id, start_url AS startUrl, max_depth AS maxDepth, max_pages AS maxPages, time_limit_ms AS timeLimitMs,
         status, started_at AS startedAt, finished_at AS finishedAt, pages_fetched AS pagesFetched,
         unfollowed, waited_ms AS waitedMs, stop_reason AS stopReason
  FROM investigations
  WHERE id = ?`

const SELECT_PAGES = `
  SELECT url, requested_url AS requestedUrl, depth, fetch_status AS fetchStatus, status_code AS statusCode, error,
         title, title_source AS titleSource, site_name AS siteName, author, date, date_source AS dateSource
  FROM pages
  WHERE investigation_id = ?
  ORDER BY id`

// A link row holds two page ids, and the crawl result wants their urls, so pages
// is joined in twice, named source and target. A link belongs to its source
// page's investigation, which is how links are found without an investigation_id.
const SELECT_LINKS = `
  SELECT source.url AS source, target.url AS target, links.link_text AS linkText,
         links.context_sentence AS contextSentence, links.is_internal AS isInternal
  FROM links
  JOIN pages AS source ON source.id = links.source_page_id
  JOIN pages AS target ON target.id = links.target_page_id
  WHERE source.investigation_id = ?
  ORDER BY links.id`

// One row per investigation, newest first. LEFT JOIN + GROUP BY count each
// investigation's pages (LEFT keeps an investigation with no pages, counted 0);
// the subquery fetches the start page's title (the one page at depth 0).
// Times are ISO text in one format, so sorting them as text sorts them by time.
const LIST_INVESTIGATIONS = `
  SELECT investigations.id,
         investigations.start_url AS startUrl,
         (SELECT title FROM pages
          WHERE pages.investigation_id = investigations.id AND pages.depth = 0) AS title,
         investigations.status,
         investigations.started_at AS startedAt,
         investigations.max_depth AS maxDepth,
         COUNT(pages.id) AS pageCount
  FROM investigations
  LEFT JOIN pages ON pages.investigation_id = investigations.id
  GROUP BY investigations.id
  ORDER BY investigations.started_at DESC, investigations.id DESC`

/*************************************************************
loadCrawl(db, id)
Functionality: Reads one saved crawl back, in the shape crawl()
  returns, with the investigation's id added. Pages and links are in
  the order they were saved, and links point at pages by url, as in
  crawl()'s result. The three reads run in one transaction, so they
  all see the database at the same moment, even if another program
  is saving to the same file.

IN:  db - database handle from openDatabase
     id - the investigation's id (from saveCrawl or listInvestigations)
OUT: { investigation: { id, startUrl, ... }, pages, links }, or null
     when there's no investigation with that id
*************************************************************/
export async function loadCrawl (db, id) {
  return inTransaction(db, () => {
    const investigation = db.prepare(SELECT_INVESTIGATION).get(id)
    if (!investigation) return null

    // node:sqlite rows are objects with no prototype; spreading them makes ordinary ones
    return {
      investigation: { ...investigation },
      pages: db.prepare(SELECT_PAGES).all(id).map(row => ({ ...row })),
      links: db.prepare(SELECT_LINKS).all(id).map(row => ({ ...row, isInternal: row.isInternal === 1 }))
    }
  })
}

/*************************************************************
listInvestigations(db)
Functionality: A short summary of every saved investigation, newest
  first (by when the crawl started; the later-saved one first on a tie).

IN:  db - database handle from openDatabase
OUT: [{ id, startUrl, title, status, startedAt, maxDepth, pageCount }]
     title is the start page's, null when it's unknown (or the start
     page couldn't be fetched). An empty database gives [].
*************************************************************/
export async function listInvestigations (db) {
  return db.prepare(LIST_INVESTIGATIONS).all().map(row => ({ ...row }))
}
