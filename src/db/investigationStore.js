import { inTransaction } from './database.js'

/*************************************************************
Investigation store
Saves crawl results to the database (and, from step 3, reads them
back). A crawl result is what crawl() returns:

  { investigation, pages, links }

In the database it becomes one investigations row, one pages row per
page and one links row per link (tables in schema.sql).

The SQL uses named parameters (:startUrl) rather than ?, so each
value visibly goes with its column. node:sqlite matches them to the
object's keys:
  - a key the SQL doesn't name is an error ("Unknown named
    parameter"), so a field added to a model but not to the database
    fails loudly instead of being dropped
  - a name the object doesn't have is stored as NULL without any
    error, so the round-trip test (save, load, compare) is what
    catches a misspelled name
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
