import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { fetchHtml, createFetchResult } from './httpClient.js'
import { urlToFilename } from './urlToFilename.js'

/*************************************************************
DEV-ONLY HTML CACHE
Saves downloaded pages to .cache/html/ so the same articles can be
re-run while developing without downloading them every time.

  - Off by default. The CLI turns it on with --cache.
  - .cache/ is git-ignored. Empty it with: npm run cache:clear
  - Nothing else imports this file except src/cli.js, so removing
    the cache later means deleting this file, urlToFilename.js and
    the --cache option in cli.js.

Each page is stored as two files named from the url:
  <domain>-<sha256>.html  the page's html
  <domain>-<sha256>.json  finalUrl, statusCode, contentType, savedAt
*************************************************************/

// .cache/html in the project root, no matter where node is run from.
// CLAIMTRACE_CACHE_DIR overrides it (the tests use a temporary folder).
const CACHE_DIR = process.env.CLAIMTRACE_CACHE_DIR ??
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.cache', 'html')

/*************************************************************
getCachedHtml(url)
Functionality: Same as fetchHtml, but checks the cache first.
  1. Creates the file name from the url
  2. If the page is saved, returns the saved copy
  3. If not, downloads it, saves it, and returns it
*************************************************************/
export async function getCachedHtml (url) {
  const { success, filename, error } = urlToFilename(url)
  if (!success) {
    const result = createFetchResult(url)
    result.error = error
    return result
  }

  if (await isSaved(filename)) {
    return readFromCache(url, filename)
  }

  const result = await fetchHtml(url)
  if (result.error === null) {
    await saveToCache(filename, result)
  }
  return result
}

// Reads a saved page and the info saved next to it
async function readFromCache (url, filename) {
  const result = createFetchResult(url)
  result.fromCache = true

  try {
    result.html = await fs.readFile(path.join(CACHE_DIR, filename), 'utf-8')
  } catch (error) {
    result.error = `Cache read failed: ${error.message}`
    return result
  }

  try {
    const info = JSON.parse(await fs.readFile(path.join(CACHE_DIR, infoFilename(filename)), 'utf-8'))
    result.finalUrl = info.finalUrl
    result.statusCode = info.statusCode
    result.contentType = info.contentType
  } catch {
    // Pages saved before the .json files existed: use the page's canonical url,
    // then the normalized version of the url that was asked for
    result.finalUrl = findCanonicalUrl(result.html) ?? urlToFilename(url).normalizedUrl
  }

  return result
}

// Saves the html and a small .json file with the final url, status code and content type
async function saveToCache (filename, result) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true })
    await fs.writeFile(path.join(CACHE_DIR, filename), result.html)
    const info = {
      requestedUrl: result.requestedUrl,
      finalUrl: result.finalUrl,
      statusCode: result.statusCode,
      contentType: result.contentType,
      savedAt: new Date().toISOString()
    }
    await fs.writeFile(path.join(CACHE_DIR, infoFilename(filename)), JSON.stringify(info, null, 2))
  } catch (error) {
    console.error(`Could not save page to cache: ${error.message}`)
  }
}

async function isSaved (filename) {
  try {
    await fs.access(path.join(CACHE_DIR, filename))
    return true
  } catch {
    return false
  }
}

// abcnews_com-<hash>.html -> abcnews_com-<hash>.json
function infoFilename (filename) {
  return filename.replace(/\.html$/, '.json')
}

// Reads <link rel="canonical" href="..."> from the html, if the page has one
function findCanonicalUrl (html) {
  const tag = html.match(/<link[^>]+rel=["']canonical["'][^>]*>/i)
  if (!tag) return null
  const href = tag[0].match(/href=["']([^"']+)["']/i)
  return href ? href[1] : null
}
