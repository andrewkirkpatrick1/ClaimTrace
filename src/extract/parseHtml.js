import * as cheerio from 'cheerio'

// Parses an html string into a cheerio document ($) that can be searched with css selectors
export function parseHtml (html) {
  return cheerio.load(html)
}
