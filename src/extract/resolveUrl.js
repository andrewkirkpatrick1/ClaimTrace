/*************************************************************
resolveUrl(href, baseUrl)
Functionality: Turns a link's href into a full url, using the page's
  url for relative links ("/news/story" -> "https://site.com/news/story").

IN: href from an <a> tag, url of the page the link is on
OUT: absolute url string, or null for anything that isn't a normal
     web page (mailto:, javascript:, tel:, broken hrefs)
*************************************************************/
export function resolveUrl (href, baseUrl) {
  try {
    const url = new URL(href, baseUrl)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}
