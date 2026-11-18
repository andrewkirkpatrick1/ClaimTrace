import fs from 'fs/promises'
import { parseArgs } from 'util'
import { fetchHtml } from './fetch/httpClient.js'
import { getCachedHtml } from './fetch/htmlCache.js'
import { processPage } from './pipeline/processPage.js'
import { crawl, CRAWL_DEFAULTS } from './crawl/crawler.js'
import { createRateLimiter, RATE_LIMITS } from './crawl/rateLimiter.js'
import { openDatabase, closeDatabase, databasePath } from './db/database.js'
import { saveCrawl, loadCrawl, listInvestigations } from './db/investigationStore.js'
import { printResult, printTotals, printCrawl, printCrawlProgress, printCrawlWait, printInvestigationList } from './output/consolePrinter.js'
import { INVESTIGATION_STATUS } from './models/investigation.js'
import { writeCrawlJson } from './output/jsonWriter.js'

const USAGE = `Usage:
  node src/cli.js [--cache] <url> [more urls...]
  node src/cli.js [--cache] --file <file with one url per line>
  node src/cli.js [--cache] --depth <n> [--max-pages <n>] [--save] [--json <file>] <url> [more urls...]
  node src/cli.js --list
  node src/cli.js --show <id> [--json <file>]

Options:
  --depth       Crawl: follow links this many levels from each url (2 in v1)
  --max-pages   Crawl page cap: the most pages to fetch per crawl (default ${CRAWL_DEFAULTS.maxPages})
  --save        Crawl: also save each crawl in the database (see --list and --show)
  --json        Crawl: also save the result to this file as JSON (one url only; replaces the file)
                With --show: write the saved investigation to this file
  --list        List the saved investigations, newest first
  --show        Print a saved investigation's report again, without crawling
  --cache       Use the dev html cache in .cache/html (saves repeat downloads)
  -f, --file    Read urls from a text file (blank lines and # comments are ignored)
  -h, --help    Show this message

Without --depth, each url is read on its own and its source links are listed.
Saved investigations are kept in data/claimtrace.db (CLAIMTRACE_DB sets another file).`

// Prints an error and makes the command exit with 1. Callers return straight after.
function fail (message) {
  console.error(message)
  process.exitCode = 1
}

// True if an option was given: a string option has a value, a true/false option is true
function given (values, name) {
  return values[name] !== undefined && values[name] !== false
}

// Reads a whole-number option like --depth 2. Prints an error and returns null if it isn't one.
function readWholeNumber (text, name, min) {
  const number = Number(text)
  if (!/^\d+$/.test(text) || number < min) {
    fail(`${name} must be a whole number ${min} or more, got "${text}"`)
    return null
  }
  return number
}

// CLAIMTRACE_MIN_DELAY_MS changes the 1 s wait between requests to one host.
// It's for the tests, whose pages all come from one local server on this
// computer; real crawls should leave it alone. Returns null (with an error)
// if it's set to something that isn't a whole number.
function readMinDelay () {
  const text = process.env.CLAIMTRACE_MIN_DELAY_MS
  if (text === undefined) return RATE_LIMITS.minDelayMs
  return readWholeNumber(text, 'CLAIMTRACE_MIN_DELAY_MS', 0)
}

// Reads urls from a text file: one per line, skipping blank lines and # comments
async function readUrlFile (filePath) {
  const text = await fs.readFile(filePath, 'utf-8')
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
}

// Saves a crawl as JSON. The report has already been printed, so if the
// file can't be written the crawl's results are still on the screen.
async function saveJson (filePath, result) {
  try {
    await writeCrawlJson(filePath, result)
    console.log(`Saved:     ${filePath}`)
  } catch (error) {
    fail(`Could not write --json file: ${error.message}`)
  }
}

// Opens the database (see databasePath). Prints why and returns null if it can't.
async function openSavedDatabase () {
  const filePath = databasePath()
  try {
    return await openDatabase(filePath)
  } catch (error) {
    fail(`Could not open the database (${filePath}): ${error.message}`)
    return null
  }
}

// Saves a crawl in the database. As with --json, the report is already on the
// screen, so if saving fails the crawl's results aren't lost from view.
async function saveToDatabase (db, result) {
  try {
    const id = await saveCrawl(db, result)
    console.log(`Saved:     investigation ${id} (show it again with --show ${id})`)
  } catch (error) {
    fail(`Could not save the crawl to the database: ${error.message}`)
  }
}

/*************************************************************
main()
Reads the options and hands over to one of the four modes:
  --list / --show   read saved investigations (listSaved, showSaved)
  --depth           crawl from each url (runCrawls)
  otherwise         read each url as one article (runArticles)
*************************************************************/
async function main () {
  let options
  try {
    options = parseArgs({
      allowPositionals: true,
      options: {
        cache: { type: 'boolean', default: false },
        depth: { type: 'string' },
        'max-pages': { type: 'string' },
        save: { type: 'boolean', default: false },
        json: { type: 'string' },
        list: { type: 'boolean', default: false },
        show: { type: 'string' },
        file: { type: 'string', short: 'f' },
        help: { type: 'boolean', short: 'h', default: false }
      }
    })
  } catch (error) {
    return fail(`${error.message}\n\n${USAGE}`)
  }

  const { values, positionals } = options
  if (values.help) {
    console.log(USAGE)
    return
  }

  if (values.list || values.show !== undefined) {
    if (!checkSavedModeOptions(values, positionals)) return
    return values.list ? listSaved() : showSaved(values)
  }

  const urls = [...positionals]
  if (values.file) {
    try {
      urls.push(...await readUrlFile(values.file))
    } catch (error) {
      return fail(`Could not read url file: ${error.message}`)
    }
  }

  if (urls.length === 0) return fail(USAGE)

  const getHtml = values.cache ? getCachedHtml : fetchHtml
  if (values.depth !== undefined) return runCrawls(urls, values, getHtml)
  return runArticles(urls, values, getHtml)
}

// --list and --show read the database instead of fetching anything, so the
// options for fetching don't go with them. Prints why and returns false if any were given.
function checkSavedModeOptions (values, positionals) {
  const mode = values.list ? '--list' : '--show'
  if (values.list && values.show !== undefined) return fail('--list and --show can\'t be used together')
  if (positionals.length > 0) return fail(`${mode} doesn't take urls (got ${positionals.join(' ')})`)

  const notAllowed = ['file', 'depth', 'max-pages', 'cache', 'save']
  if (values.list) notAllowed.push('json')
  for (const option of notAllowed) {
    if (given(values, option)) return fail(`--${option} can't be used with ${mode}`)
  }
  return true
}

// --list: every saved investigation, newest first
async function listSaved () {
  const db = await openSavedDatabase()
  if (!db) return
  try {
    printInvestigationList(await listInvestigations(db))
  } finally {
    await closeDatabase(db)
  }
}

// --show <id>: the saved crawl's report, exactly as the crawl printed it, and with --json a copy as a file
async function showSaved (values) {
  const id = readWholeNumber(values.show, '--show', 1)
  if (id === null) return

  const db = await openSavedDatabase()
  if (!db) return
  try {
    const result = await loadCrawl(db, id)
    if (!result) return fail(`No saved investigation with id ${id} (see --list)`)

    // A crawl the server is still running (or has waiting) has no results to show yet
    const { status } = result.investigation
    if (status === INVESTIGATION_STATUS.QUEUED || status === INVESTIGATION_STATUS.RUNNING) {
      return fail(`Investigation ${id} hasn't finished yet (status ${status}), so there's nothing to show`)
    }

    const started = result.investigation.startedAt.slice(0, 16).replace('T', ' ')
    console.log(`Saved investigation ${id}, crawled ${started} UTC`)
    printCrawl(result)
    if (values.json !== undefined) await saveJson(values.json, result)
  } finally {
    await closeDatabase(db)
  }
}

// --depth: crawl from each url, then print, and save with --json and --save
async function runCrawls (urls, values, getHtml) {
  const maxDepth = readWholeNumber(values.depth, '--depth', 0)
  const maxPages = values['max-pages'] === undefined
    ? CRAWL_DEFAULTS.maxPages
    : readWholeNumber(values['max-pages'], '--max-pages', 1)
  const minDelayMs = readMinDelay()
  if (maxDepth === null || maxPages === null || minDelayMs === null) return

  // One file holds one investigation. Checked before crawling, so nothing is fetched for nothing.
  if (values.json !== undefined && urls.length > 1) {
    return fail(`--json saves one crawl, so it takes one url (got ${urls.length})`)
  }

  // Opened before crawling for the same reason: a database that can't be used
  // stops the command now, not after a minute of crawling
  const db = values.save ? await openSavedDatabase() : null
  if (values.save && !db) return

  // One rate limiter for the whole run, so crawling two urls in a row
  // doesn't send a second crawl's first request straight after the first's last
  const rateLimiter = createRateLimiter({ minDelayMs })

  try {
    for (const url of urls) {
      const result = await crawl(url, { maxDepth, maxPages, getHtml, rateLimiter, onPage: printCrawlProgress, onWait: printCrawlWait })
      printCrawl(result)
      if (values.json !== undefined) await saveJson(values.json, result)
      if (db) await saveToDatabase(db, result)
    }
  } finally {
    if (db) await closeDatabase(db)
  }
}

// No --depth: read each url as one article and list its source links
async function runArticles (urls, values, getHtml) {
  for (const option of ['max-pages', 'json', 'save']) {
    if (given(values, option)) return fail(`--${option} only applies to crawls, add --depth <n>`)
  }

  // One article at a time so each article's output stays together and in order
  const results = []
  for (const url of urls) {
    const result = await processPage(url, { getHtml })
    printResult(result)
    results.push(result)
  }
  printTotals(results)
}

await main()
