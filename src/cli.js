import fs from 'fs/promises'
import { parseArgs } from 'util'
import { fetchHtml } from './fetch/httpClient.js'
import { getCachedHtml } from './fetch/htmlCache.js'
import { processPage } from './pipeline/processPage.js'
import { crawl, CRAWL_DEFAULTS } from './crawl/crawler.js'
import { createRateLimiter, RATE_LIMITS } from './crawl/rateLimiter.js'
import { printResult, printTotals, printCrawl, printCrawlProgress, printCrawlWait } from './output/consolePrinter.js'
import { writeCrawlJson } from './output/jsonWriter.js'

const USAGE = `Usage:
  node src/cli.js [--cache] <url> [more urls...]
  node src/cli.js [--cache] --file <file with one url per line>
  node src/cli.js [--cache] --depth <n> [--max-pages <n>] [--json <file>] <url>

Options:
  --depth       Crawl: follow links this many levels from each url (2 in v1)
  --max-pages   Crawl page cap: the most pages to fetch per crawl (default ${CRAWL_DEFAULTS.maxPages})
  --json        Crawl: also save the result to this file as JSON (one url only; replaces the file)
  --cache       Use the dev html cache in .cache/html (saves repeat downloads)
  -f, --file    Read urls from a text file (blank lines and # comments are ignored)
  -h, --help    Show this message

Without --depth, each url is read on its own and its source links are listed.`

// Reads a whole-number option like --depth 2. Prints an error and returns null if it isn't one.
function readWholeNumber (text, name, min) {
  const number = Number(text)
  if (!/^\d+$/.test(text) || number < min) {
    console.error(`${name} must be a whole number ${min} or more, got "${text}"`)
    process.exitCode = 1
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
    console.error(`Could not write --json file: ${error.message}`)
    process.exitCode = 1
  }
}

async function main () {
  let options
  try {
    options = parseArgs({
      allowPositionals: true,
      options: {
        cache: { type: 'boolean', default: false },
        depth: { type: 'string' },
        'max-pages': { type: 'string' },
        json: { type: 'string' },
        file: { type: 'string', short: 'f' },
        help: { type: 'boolean', short: 'h', default: false }
      }
    })
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`)
    process.exitCode = 1
    return
  }

  const { values, positionals } = options
  if (values.help) {
    console.log(USAGE)
    return
  }

  const urls = [...positionals]
  if (values.file) {
    try {
      urls.push(...await readUrlFile(values.file))
    } catch (error) {
      console.error(`Could not read url file: ${error.message}`)
      process.exitCode = 1
      return
    }
  }

  if (urls.length === 0) {
    console.error(USAGE)
    process.exitCode = 1
    return
  }

  const getHtml = values.cache ? getCachedHtml : fetchHtml

  // Crawl mode: --depth given
  if (values.depth !== undefined) {
    const maxDepth = readWholeNumber(values.depth, '--depth', 0)
    const maxPages = values['max-pages'] === undefined
      ? CRAWL_DEFAULTS.maxPages
      : readWholeNumber(values['max-pages'], '--max-pages', 1)
    const minDelayMs = readMinDelay()
    if (maxDepth === null || maxPages === null || minDelayMs === null) return

    // One file holds one investigation. Checked before crawling, so nothing is fetched for nothing.
    if (values.json !== undefined && urls.length > 1) {
      console.error(`--json saves one crawl, so it takes one url (got ${urls.length})`)
      process.exitCode = 1
      return
    }

    // One rate limiter for the whole run, so crawling two urls in a row
    // doesn't send a second crawl's first request straight after the first's last
    const rateLimiter = createRateLimiter({ minDelayMs })

    for (const url of urls) {
      const result = await crawl(url, { maxDepth, maxPages, getHtml, rateLimiter, onPage: printCrawlProgress, onWait: printCrawlWait })
      printCrawl(result)
      if (values.json !== undefined) await saveJson(values.json, result)
    }
    return
  }

  for (const option of ['max-pages', 'json']) {
    if (values[option] !== undefined) {
      console.error(`--${option} only applies to crawls, add --depth <n>`)
      process.exitCode = 1
      return
    }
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
