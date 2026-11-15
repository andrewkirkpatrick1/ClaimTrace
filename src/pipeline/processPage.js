import { fetchHtml } from '../fetch/httpClient.js'
import { parseHtml } from '../extract/parseHtml.js'
import { extractMetadata } from '../extract/metadata.js'
import { findBody } from '../extract/findBody.js'
import { findSources } from '../extract/findSources.js'
import { createPage, FETCH_STATUS } from '../models/page.js'

/*************************************************************
processPage(url, { getHtml, depth })
Functionality: Runs one url through the whole pipeline and returns
  what it found. It prints nothing, so the CLI, the crawler and later
  the API can all use it.

  fetch -> parse -> metadata -> find body -> find source links

  It never throws: every outcome, including unexpected errors, comes
  back as a page with a fetchStatus.

IN:  url
     getHtml - function used to get html (fetchHtml by default, or getCachedHtml)
     depth   - links away from the starting article, stored on the page (default 0)
OUT: { page, links, body, summary }
     page    - Page (see models/page.js)
     links   - Links found in the article body ([] unless fetchStatus is ok)
     body    - findBody result { text, element, method }, null unless ok
     summary - findSources summary of kept and skipped links, null unless ok
*************************************************************/
export async function processPage (url, { getHtml = fetchHtml, depth = 0 } = {}) {
  try {
    return await runPipeline(url, getHtml, depth)
  } catch (error) {
    // A bug or a page shaped in a way nothing expected: record it instead of crashing the crawl
    return pageOnly(createPage({
      url,
      depth,
      fetchStatus: FETCH_STATUS.FAILED,
      error: `Unexpected error: ${error.message}`
    }))
  }
}

async function runPipeline (url, getHtml, depth) {
  const fetchResult = await getHtml(url)
  const pageInfo = {
    url: fetchResult.finalUrl ?? url,
    requestedUrl: url,
    depth,
    statusCode: fetchResult.statusCode
  }

  if (fetchResult.error !== null) {
    // timedOut and notHtml have their own status; every other problem is "failed"
    const fetchStatus = fetchResult.failure ?? FETCH_STATUS.FAILED
    return pageOnly(createPage({ ...pageInfo, fetchStatus, error: fetchResult.error }))
  }

  const doc = parseHtml(fetchResult.html)
  const metadata = extractMetadata(doc, pageInfo.url)

  const body = findBody(doc)
  if (!body) {
    // Still a page in the trail (a government site, a homepage...), just with no links to follow
    return pageOnly(createPage({ ...pageInfo, fetchStatus: FETCH_STATUS.NO_ARTICLE, metadata }))
  }

  const { links, summary } = findSources(doc, body.element, pageInfo.url)

  return {
    page: createPage({ ...pageInfo, fetchStatus: FETCH_STATUS.OK, metadata }),
    links,
    body,
    summary
  }
}

// Result for a page with no article: nothing to follow
function pageOnly (page) {
  return { page, links: [], body: null, summary: null }
}
