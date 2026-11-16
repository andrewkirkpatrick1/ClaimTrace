import { resolveUrl } from '../url/resolveUrl.js'
import { cleanText } from './text.js'
import { createLink } from '../models/link.js'

// Areas of a page whose links are never sources (menus, share bars, related stories, etc.)
const EXCLUDED_AREAS = [
  'nav', 'header', 'footer', 'aside', 'figure',
  '[class*="share"]', '[class*="related"]', '[class*="newsletter"]', '[class*="promo"]'
].join(', ')

// Pieces of a url that mean it's a share button, app download, hidden email or topic page, not a source
const EXCLUDED_URL_PATTERNS = [
  'sharer', 'intent/post', 'intent/tweet', 'dialog/share', 'shareArticle', // share buttons
  'onelink.me',                                                           // "get the app" links
  '/cdn-cgi/l/email-protection',                                          // email address hidden by Cloudflare
  '/category/', '/tag/', '/tags/', '/topic/', '/author/'                  // topic and author pages
]

// Abbreviations that end in a period but don't end a sentence
const ABBREVIATIONS = ['Jan', 'Feb', 'Mar', 'Apr', 'Aug', 'Sept', 'Sep', 'Oct', 'Nov', 'Dec',
  'Mr', 'Mrs', 'Ms', 'Dr', 'Rep', 'Sen', 'Gov', 'Gen', 'Lt', 'Col', 'Sgt', 'Jr', 'Sr', 'St', 'Mt', 'No', 'vs']

/*************************************************************
findSources(doc, container, finalUrl)
Functionality: Finds the links inside the article's paragraphs,
  skipping navigation, share buttons, links back to the same page
  and duplicates. Counts every skipped link by the reason it was skipped.

IN: cheerio obj, article container (cheerio selection or null), final url of the page
OUT: { links, summary }
  links   - array of Link objs (see models/link.js), with finalUrl as the source
  summary - { found, kept, skipped, skippedBy: { reason: count } }
*************************************************************/
export function findSources (doc, container, finalUrl) {
  const targetArea = pickTargetArea(doc, container)
  const pageUrl = new URL(finalUrl)
  const seenUrls = new Set()
  const links = []
  const summary = createSummary()

  for (const element of targetArea.find('p a[href]').toArray()) {
    summary.found++
    const $el = doc(element)

    // Links with no text are icons/buttons, not citations
    const linkText = cleanText($el.text())
    if (!linkText) { skip(summary, 'noText'); continue }
    if (isPromoText(linkText)) { skip(summary, 'promo'); continue }

    if ($el.closest(EXCLUDED_AREAS).length > 0) { skip(summary, 'excludedArea'); continue }

    // Turn relative links into full urls (also rejects mailto:, javascript:, etc.)
    const absoluteUrl = resolveUrl($el.attr('href'), finalUrl)
    if (!absoluteUrl) { skip(summary, 'notWebPage'); continue }

    const url = cleanUrl(absoluteUrl)
    if (isSamePage(url, pageUrl)) { skip(summary, 'samePage'); continue }
    if (isExcludedUrl(url)) { skip(summary, 'excludedUrl'); continue }

    // Keep the first time a url shows up, it usually has the best context
    if (seenUrls.has(url.href)) { skip(summary, 'duplicate'); continue }
    seenUrls.add(url.href)

    const paragraphText = cleanText($el.closest('p').text())

    links.push(createLink(
      finalUrl,
      url.href,
      linkText,
      findContextSentence(paragraphText, linkText),
      sameSite(url, pageUrl)
    ))
    summary.kept++
  }

  return { links, summary }
}

/*************************************************************
Summary of what findSources kept and skipped.
skippedBy reasons:
  noText       - link has no text (icons, image links)
  promo        - ALL-CAPS promo text ("CLICK HERE TO GET THE APP")
  excludedArea - inside a menu, footer, share bar, related box, etc.
  notWebPage   - mailto:, javascript:, tel: or a broken href
  samePage     - links back to the article itself
  excludedUrl  - share button, app download, hidden email, topic or author page
  duplicate    - url was already kept earlier in the article
*************************************************************/
function createSummary () {
  return {
    found: 0,
    kept: 0,
    skipped: 0,
    skippedBy: {
      noText: 0,
      promo: 0,
      excludedArea: 0,
      notWebPage: 0,
      samePage: 0,
      excludedUrl: 0,
      duplicate: 0
    }
  }
}

function skip (summary, reason) {
  summary.skipped++
  summary.skippedBy[reason]++
}

// One readable line, only listing reasons that actually happened, e.g.
// "Kept 7 of 12 links (skipped 5: 3 duplicate, 2 samePage)"
export function formatSummary (summary) {
  const reasons = Object.entries(summary.skippedBy)
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => `${count} ${reason}`)
    .join(', ')

  const skippedPart = summary.skipped > 0 ? ` (skipped ${summary.skipped}: ${reasons})` : ''
  return `Kept ${summary.kept} of ${summary.found} links${skippedPart}`
}

// Uses the container if one was found, otherwise the first of article / main / whole page
// that actually has links inside paragraphs
function pickTargetArea (doc, container) {
  if (container && container.length > 0) return container

  for (const selector of ['article', 'main']) {
    const area = doc(selector)
    if (area.find('p a[href]').length > 0) return area
  }
  return doc.root()
}

// Removes #fragments and utm_ tracking params so the same page isn't counted twice
function cleanUrl (absoluteUrl) {
  const url = new URL(absoluteUrl)
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith('utm_')) url.searchParams.delete(key)
  }
  return url
}

// Same page = same site and path, ignoring the query string (CNN's ?post-id= links)
function isSamePage (url, pageUrl) {
  return sameSite(url, pageUrl) && trimSlash(url.pathname) === trimSlash(pageUrl.pathname)
}

function isExcludedUrl (url) {
  return EXCLUDED_URL_PATTERNS.some(pattern => url.href.includes(pattern))
}

// ALL-CAPS link text like "CLICK HERE TO GET THE APP" or a promoted headline.
// Short all-caps text (NOAA, CDC) is allowed.
function isPromoText (text) {
  const letters = text.replace(/[^A-Za-z]/g, '')
  return letters.length > 12 && letters === letters.toUpperCase()
}

// www.cnn.com and cnn.com count as the same site
function sameSite (url, pageUrl) {
  return url.hostname.replace(/^www\./, '') === pageUrl.hostname.replace(/^www\./, '')
}

function trimSlash (path) {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
}

// Picks the sentence in the paragraph that contains the link text,
// falls back to the whole paragraph if it can't be split cleanly
function findContextSentence (paragraphText, linkText) {
  return splitSentences(paragraphText).find(sentence => sentence.includes(linkText)) ?? paragraphText
}

// Splits on . ! ? followed by a capital letter, then glues back pieces that
// were only split at an abbreviation ("a Sept. 12 letter", "Rep. Ann Wagner")
function splitSentences (text) {
  const pieces = text.split(/(?<=[.!?]["”’]?)\s+(?=["“‘(]?[A-Z0-9])/)
  const sentences = []

  for (const piece of pieces) {
    const previous = sentences[sentences.length - 1]
    const lastWord = previous?.split(' ').pop().replace(/\.$/, '')
    if (previous && ABBREVIATIONS.includes(lastWord)) {
      sentences[sentences.length - 1] = `${previous} ${piece}`
    } else {
      sentences.push(piece)
    }
  }
  return sentences
}
