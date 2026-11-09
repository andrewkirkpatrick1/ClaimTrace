/*************************************************************
createArticle(url, metadata, body, links)
One processed article: where it is, what it is, and what it links to.

  url         - final url of the page
  title, titleSource, siteName, author, date, dateSource
              - from extractMetadata (null when missing)
  body        - the article's text
  links       - source links from findSources
*************************************************************/
export function createArticle (url, metadata, body, links) {
  return {
    url,
    ...metadata,
    body,
    links
  }
}
