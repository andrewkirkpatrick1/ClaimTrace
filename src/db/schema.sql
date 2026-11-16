-- ClaimTrace database schema, version 1 (SCHEMA_VERSION in database.js)
--
-- One investigation (a crawl) has many pages, and links join two pages of
-- the same investigation. The columns match the JSON output fields
-- (README "JSON output"), in snake_case.
--
-- openDatabase() runs this file once, on a new empty database. IF NOT EXISTS
-- is only a safety net: running it on a database that already has the
-- tables changes nothing.
--
-- STRICT makes SQLite check each value's type, like most databases do.
-- Without it SQLite would store 'two' in an INTEGER column without complaint.
--
-- Times are ISO text ('2026-11-16T01:05:09.148Z'). SQLite has no true/false
-- type, so is_internal is 1 or 0. Status values aren't checked here:
-- FETCH_STATUS, INVESTIGATION_STATUS and STOP_REASON in src/models/ stay the
-- one list of allowed values.


-- One crawl, started from one url
CREATE TABLE IF NOT EXISTS investigations (
  id            INTEGER PRIMARY KEY,  -- SQLite picks the next number when a row is added
  start_url     TEXT    NOT NULL,
  max_depth     INTEGER NOT NULL,
  max_pages     INTEGER NOT NULL,
  time_limit_ms INTEGER NOT NULL,
  status        TEXT    NOT NULL,     -- running, done or failed
  started_at    TEXT    NOT NULL,
  finished_at   TEXT,                 -- null while running
  pages_fetched INTEGER NOT NULL,
  unfollowed    INTEGER NOT NULL,
  waited_ms     INTEGER NOT NULL,
  stop_reason   TEXT                  -- null while running
) STRICT;


-- One page (graph node) found by one investigation, fetched or not.
-- The same url found by two investigations is two rows: each crawl keeps
-- what it saw, since titles and dates can change.
CREATE TABLE IF NOT EXISTS pages (
  id               INTEGER PRIMARY KEY,
  -- Foreign key: the investigation must exist, and deleting it deletes its pages
  investigation_id INTEGER NOT NULL REFERENCES investigations (id) ON DELETE CASCADE,
  url              TEXT    NOT NULL,  -- after redirects
  requested_url    TEXT    NOT NULL,
  depth            INTEGER NOT NULL,
  fetch_status     TEXT    NOT NULL,
  status_code      INTEGER,           -- null when there was no response
  error            TEXT,
  -- From the page, null when unknown: never guessed
  title            TEXT,
  title_source     TEXT,
  site_name        TEXT,
  author           TEXT,
  date             TEXT,
  date_source      TEXT,
  -- A url appears once per crawl (the crawler merges redirects into one page)
  UNIQUE (investigation_id, url)
) STRICT;


-- One page linking to another (graph edge). It means "links to", nothing more.
-- There's no investigation_id: a link belongs to its source page's investigation.
CREATE TABLE IF NOT EXISTS links (
  id               INTEGER PRIMARY KEY,
  -- Both ends must be saved pages; deleting a page deletes the links to and from it
  source_page_id   INTEGER NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  target_page_id   INTEGER NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  link_text        TEXT    NOT NULL,
  context_sentence TEXT    NOT NULL,
  is_internal      INTEGER NOT NULL CHECK (is_internal IN (0, 1)),
  -- The crawler keeps each source -> target pair once and drops self-links
  UNIQUE (source_page_id, target_page_id),
  CHECK (source_page_id != target_page_id)
) STRICT;

-- UNIQUE (source_page_id, target_page_id) already makes "links from page 7"
-- fast. This makes "links to page 7" fast too, which every cascade delete needs.
CREATE INDEX IF NOT EXISTS links_by_target ON links (target_page_id);
