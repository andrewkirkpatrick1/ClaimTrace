import { getJsonLdNodes, hasType } from './jsonLd.js'
import { cleanText } from './text.js'

/*************************************************************
extractMetadata(doc, pageUrl)
Functionality: Pulls the title, site name, author and publication
  date from a page's metadata. Each value is taken from the first
  place that has it, and title and date also record where they came
  from, so a wrong date can be traced back to its source.

  Order checked:
  title - schema headline, og:title, twitter:title, first <h1>, <title>
  date  - schema datePublished, then common published-time meta tags
  site  - schema publisher name, og:site_name, then the url's domain
  author - schema author name(s), then meta[name="author"]

IN: cheerio obj, final url of the page
OUT: { title, titleSource, siteName, author, date, dateSource }
     Missing values are null. date is an ISO string (2026-10-09T14:00:00.000Z).
*************************************************************/
export function extractMetadata (doc, pageUrl) {
  const article = findArticleNode(doc)

  const title = firstFound([
    ['schema:headline', article?.headline],
    ['og:title', doc('meta[property="og:title"]').attr('content')],
    ['twitter:title', doc('meta[name="twitter:title"]').attr('content')],
    ['h1', doc('h1').first().text()],
    ['title', doc('title').text()]
  ])

  const date = firstFound([
    ['schema:datePublished', article?.datePublished],
    ['meta:article:published_time', doc('meta[property="article:published_time"]').attr('content')],
    ['meta:article:published_time', doc('meta[name="article:published_time"]').attr('content')],
    ['meta:dc.date', doc('meta[name="dc.date"]').attr('content')],
    ['meta:Date', doc('meta[name="Date"]').attr('content')],
    ['meta:og:pubdate', doc('meta[property="og:pubdate"]').attr('content')]
  ], toIsoDate)

  const siteName = firstFound([
    ['schema:publisher', nameOf(article?.publisher)],
    ['og:site_name', doc('meta[property="og:site_name"]').attr('content')],
    ['domain', new URL(pageUrl).hostname.replace(/^www\./, '')]
  ])

  const author = firstFound([
    ['schema:author', nameOf(article?.author)],
    ['meta:author', doc('meta[name="author"]').attr('content')]
  ])

  return {
    title: title.value,
    titleSource: title.source,
    siteName: siteName.value,
    author: author.value,
    date: date.value,
    dateSource: date.source
  }
}

// Schema types that describe the article itself, best match first
const ARTICLE_TYPES = [
  ['NewsArticle', 'ReportageNewsArticle', 'AnalysisNewsArticle'],
  ['LiveBlogPosting', 'BlogPosting'],
  ['Article']
]

// Returns the JSON-LD node for the article, preferring NewsArticle over BlogPosting over Article
function findArticleNode (doc) {
  const nodes = getJsonLdNodes(doc)
  for (const types of ARTICLE_TYPES) {
    const match = nodes.find(node => hasType(node, types))
    if (match) return match
  }
  return null
}

// Returns { value, source } for the first candidate with a usable value,
// or { value: null, source: null } if none have one.
// convert (optional) turns the raw value into the final one, returning null to skip it.
function firstFound (candidates, convert = value => value) {
  for (const [source, raw] of candidates) {
    if (typeof raw !== 'string') continue
    const value = convert(cleanText(raw))
    if (value) return { value, source }
  }
  return { value: null, source: null }
}

// "2026-10-09T10:00:00-04:00" -> "2026-10-09T14:00:00.000Z", null if it isn't a date
function toIsoDate (text) {
  const timestamp = Date.parse(text)
  return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString()
}

// Schema authors/publishers can be a string, an object with a name, or an array of either
function nameOf (value) {
  const items = Array.isArray(value) ? value : [value]
  const names = items
    .map(item => (typeof item === 'string' ? item : item?.name))
    .filter(name => typeof name === 'string' && name.trim().length !== 0)
  return names.length !== 0 ? names.join(', ') : null
}
