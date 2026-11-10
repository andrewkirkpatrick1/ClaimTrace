/*************************************************************
normalizeUrl(url)
Functionality: Rewrites a url into one standard form, so different
  ways of writing the same page compare as equal. The crawler uses
  this to tell whether it has already seen a page, and the dev cache
  uses it to name saved files.

  1. Lower-cases the protocol and domain (HTTPS://WWW.Site.com -> https://www.site.com)
  2. Removes the #fragment (#comments)
  3. Sorts the query parameters (?b=2&a=1 -> ?a=1&b=2)
  4. Removes a trailing slash from the path (/news/story/ -> /news/story)

  The path keeps its case: servers can treat /News and /news as
  different pages.

IN: url string
OUT: normalized url string, or null if it isn't a valid url
*************************************************************/
export function normalizeUrl (urlString) {
  let url
  try {
    url = new URL(urlString)
  } catch {
    return null
  }

  url.protocol = url.protocol.toLowerCase()
  url.hostname = url.hostname.toLowerCase()
  url.hash = ''
  url.searchParams.sort()

  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.slice(0, -1)
  }

  return url.href
}
