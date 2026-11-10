/*************************************************************
Page (a node in the graph)
One web page found during an investigation, whether or not it could
be fetched. A page that couldn't be fetched is still a page, with a
fetchStatus saying why, so gaps in the trail stay visible.
*************************************************************/

// What happened when the page was processed
export const FETCH_STATUS = Object.freeze({
  OK: 'ok', //                fetched, and an article body was found
  NO_ARTICLE: 'noArticle', // fetched, but the page has no article body
  FAILED: 'failed' //         couldn't be fetched (network error, 403/404/500, invalid url)
})
// Planned for Milestone 3: timedOut, notHtml, blockedByRobots, outOfScope

/*************************************************************
createPage({ url, requestedUrl, depth, fetchStatus, statusCode, error, metadata })

  url          - final url of the page (after redirects)
  requestedUrl - url that was asked for (same as url if there was no redirect)
  depth        - links away from the starting article (start = 0)
  fetchStatus  - one of FETCH_STATUS
  statusCode   - HTTP status, null if there was no response
  error        - what went wrong, null if nothing did
  metadata     - from extractMetadata: title, titleSource, siteName,
                 author, date, dateSource (missing values are null)
*************************************************************/
export function createPage ({ url, requestedUrl = url, depth = 0, fetchStatus, statusCode = null, error = null, metadata = {} }) {
  return {
    url,
    requestedUrl,
    depth,
    fetchStatus,
    statusCode,
    error,
    title: metadata.title ?? null,
    titleSource: metadata.titleSource ?? null,
    siteName: metadata.siteName ?? null,
    author: metadata.author ?? null,
    date: metadata.date ?? null,
    dateSource: metadata.dateSource ?? null
  }
}
