import { getJsonLdNodes } from './jsonLd.js'
import { cleanText } from './text.js'

/*************************************************************
findBody(doc)
Functionality: Finds the article body in parsed html.
  Tries, in order:
  1. Schema (JSON-LD) articleBody text (plus every post's text for
     live blogs), then finds the element in the page that holds those
     same paragraphs
  2. If there's no schema text, finds the element that holds most of
     the page's long paragraphs (articles are mostly long paragraphs,
     menus and footers aren't)

IN: cheerio obj
OUT: { text, element, method } or null if nothing looks like an article
  text    - the article's text
  element - cheerio selection of the body container, or null if it
            couldn't be found (findSources then searches the page)
  method  - 'schema' or 'paragraphs', which search found it
*************************************************************/

// Paragraphs in these areas are never article text
const NON_ARTICLE_AREAS = 'nav, header, footer, aside, figure, form, [class*="newsletter"], [class*="related"], [class*="promo"]'

// A paragraph needs at least this many characters to count as article text
const MIN_PARAGRAPH_LENGTH = 80

// The container must hold at least this share of the article's paragraphs
const COVERAGE = 0.8

export function findBody (doc) {
  const schemaText = searchSchema(doc)

  if (schemaText) {
    const paragraphs = paragraphsInText(doc, schemaText)
    return {
      text: schemaText,
      element: findContainer(doc, paragraphs),
      method: 'schema'
    }
  }

  const paragraphs = articleParagraphs(doc)
  if (paragraphs.length === 0) return null

  const element = findContainer(doc, paragraphs)
  const text = paragraphs.map(p => cleanText(doc(p).text())).join('\n\n')

  return { text, element, method: 'paragraphs' }
}

/*************************************************************
searchSchema(doc)
Returns the articleBody text from the page's JSON-LD, or null.
Live blogs (LiveBlogPosting) keep most of their text in
liveBlogUpdate, one entry per post, so those get added too.
*************************************************************/
function searchSchema (doc) {
  for (const node of getJsonLdNodes(doc)) {
    const updates = Array.isArray(node.liveBlogUpdate) ? node.liveBlogUpdate : []

    const parts = [node.articleBody, ...updates.map(update => update?.articleBody)]
      .filter(part => typeof part === 'string' && part.trim().length !== 0)

    if (parts.length !== 0) {
      return parts.join('\n\n')
    }
  }

  return null
}

/*************************************************************
paragraphsInText(doc, text)
Returns the <p> elements whose text also appears in the schema text,
so we know which paragraphs on the page are the real article
*************************************************************/
function paragraphsInText (doc, text) {
  const articleText = cleanText(text)

  return doc('p').toArray().filter(p => {
    const paragraphText = cleanText(doc(p).text())
    if (paragraphText.length < 30) return false

    // Compare the start of the paragraph, html and schema text don't always match exactly at the end
    return articleText.includes(paragraphText.slice(0, 60))
  })
}

/*************************************************************
articleParagraphs(doc)
Returns <p> elements that look like article text: long enough,
not mostly links, and not inside menus, footers, etc.
*************************************************************/
function articleParagraphs (doc) {
  return doc('p').toArray().filter(p => {
    const $p = doc(p)
    const paragraphText = cleanText($p.text())
    if (paragraphText.length < MIN_PARAGRAPH_LENGTH) return false
    if ($p.closest(NON_ARTICLE_AREAS).length > 0) return false

    // Mostly-link paragraphs are lists of headlines, not article text
    const linkTextLength = cleanText($p.find('a').text()).length
    return linkTextLength / paragraphText.length < 0.5
  })
}

/*************************************************************
findContainer(doc, paragraphs)
Returns the deepest element that holds at least 80% of the given
paragraphs. Works for normal articles (one body div) and live blogs
(a wrapper around many posts). Returns null if there are no paragraphs.
*************************************************************/
function findContainer (doc, paragraphs) {
  if (paragraphs.length === 0) return null

  // Count how many of the paragraphs each ancestor element holds
  const counts = new Map()
  for (const p of paragraphs) {
    for (const ancestor of doc(p).parents().toArray()) {
      counts.set(ancestor, (counts.get(ancestor) ?? 0) + 1)
    }
  }

  // Of the ancestors holding enough of the paragraphs, keep the deepest one
  const needed = Math.ceil(paragraphs.length * COVERAGE)
  let best = null
  let bestDepth = -1

  for (const [ancestor, count] of counts) {
    if (count < needed) continue
    const depth = doc(ancestor).parents().length
    if (depth > bestDepth) {
      best = ancestor
      bestDepth = depth
    }
  }

  return best ? doc(best) : null
}
