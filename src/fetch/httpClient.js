import { USER_AGENT } from './userAgent.js'

// Ask for html first; sites that serve several formats send the right one
const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5'

/*************************************************************
fetchHtml(url)
Functionality: Downloads a page's html from the web.

IN: url string
OUT: fetch result obj (see createFetchResult). error is null on
     success, otherwise a message saying what went wrong.
*************************************************************/
export async function fetchHtml (url) {
  const result = createFetchResult(url)

  let response = null
  try {
    response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: ACCEPT } })
  } catch (error) {
    // no response exists here, so there is no status code
    result.error = `Fetch failed: ${error.message}`
    return result
  }

  result.finalUrl = response.url
  result.statusCode = response.status
  result.contentType = response.headers.get('content-type')

  if (!response.ok) {
    result.error = `Response failed: ${response.status} ${response.statusText}`
    return result
  }

  result.html = await response.text()
  return result
}

/*************************************************************
createFetchResult(url)
The object every way of getting html returns:
  requestedUrl - the url that was asked for
  finalUrl     - the url after redirects (links are resolved against this)
  statusCode   - HTTP status (200, 404, ...), null if there was no response
  contentType  - e.g. "text/html; charset=utf-8"
  html         - the page's html, null on failure
  fromCache    - true when the html came from the dev cache
  error        - null on success, otherwise what went wrong
*************************************************************/
export function createFetchResult (url) {
  return {
    requestedUrl: url,
    finalUrl: null,
    statusCode: null,
    contentType: null,
    html: null,
    fromCache: false,
    error: null
  }
}
