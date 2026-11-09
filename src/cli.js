import fs from 'fs/promises'
import { parseArgs } from 'util'
import { fetchHtml } from './fetch/httpClient.js'
import { getCachedHtml } from './fetch/htmlCache.js'
import { parseHtml } from './extract/parseHtml.js'
import { extractMetadata } from './extract/metadata.js'
import { findBody } from './extract/findBody.js'
import { findSources } from './extract/findSources.js'
import { createArticle } from './article.js'
import { printArticle, printError, printTotals } from './output/consolePrinter.js'

const USAGE = `Usage:
  node src/cli.js [--cache] <url> [more urls...]
  node src/cli.js [--cache] --file <file with one url per line>

Options:
  --cache       Use the dev html cache in .cache/html (saves repeat downloads)
  -f, --file    Read urls from a text file (blank lines and # comments are ignored)
  -h, --help    Show this message`

/*************************************************************
processArticle(url, getHtml)
Functionality: Runs one url through the pipeline:
  fetch -> parse -> metadata -> find body -> find source links -> print

IN: url, the function used to get html (fetchHtml or getCachedHtml)
OUT: article obj, or null if the page couldn't be fetched or has no article
*************************************************************/
async function processArticle (url, getHtml) {
  const fetchResult = await getHtml(url)
  if (fetchResult.error !== null) {
    printError(url, fetchResult.error)
    return null
  }

  const doc = parseHtml(fetchResult.html)

  const body = findBody(doc)
  if (!body) {
    printError(fetchResult.finalUrl, 'no article body found')
    return null
  }

  const metadata = extractMetadata(doc, fetchResult.finalUrl)
  const { links, summary } = findSources(doc, body.element, fetchResult.finalUrl)
  const article = createArticle(fetchResult.finalUrl, metadata, body.text, links)

  printArticle(article, body, summary)
  return article
}

// Reads urls from a text file: one per line, skipping blank lines and # comments
async function readUrlFile (filePath) {
  const text = await fs.readFile(filePath, 'utf-8')
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
}

async function main () {
  let options
  try {
    options = parseArgs({
      allowPositionals: true,
      options: {
        cache: { type: 'boolean', default: false },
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

  // One article at a time so each article's output stays together and in order
  const results = []
  for (const url of urls) {
    results.push(await processArticle(url, getHtml))
  }
  printTotals(results)
}

await main()
