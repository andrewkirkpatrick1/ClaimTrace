import { formatSummary } from '../extract/findSources.js'

const WIDTH = 100
const DIVIDER = '='.repeat(WIDTH)
const INDENT = '     '

/*************************************************************
printArticle(article, body, summary)
Functionality: Prints one article's source links in a readable list:
  a header with the url, title, site, author, date, how the body was
  found and the kept/skipped summary, then each link's text, url and
  the sentence around it.

IN: article obj, findBody result, findSources summary
*************************************************************/
export function printArticle (article, body, summary) {
  const lines = [DIVIDER, article.url, DIVIDER]

  lines.push(`Title:     ${article.title ?? 'unknown'}`)
  lines.push(`Site:      ${article.siteName ?? 'unknown'}`)
  lines.push(`Author:    ${article.author ?? 'unknown'}`)
  lines.push(`Published: ${article.date ? `${article.date}  (from ${article.dateSource})` : 'unknown'}`)
  lines.push(`Body:      found by ${body.method}, ${body.text.length.toLocaleString()} characters`)
  if (body.method === 'paragraphs') {
    lines.push('Warning: page has no schema text, the body was guessed from its paragraphs')
  }
  if (!body.element) {
    lines.push('Warning: could not find the body element, links were searched across the page')
  }
  lines.push(`Links:     ${formatSummary(summary)}`)
  lines.push('')

  if (article.links.length === 0) {
    lines.push('  No source links found in the article body.')
    lines.push('')
  }

  article.links.forEach((link, index) => {
    const number = `${index + 1}.`.padStart(4)
    const kind = link.isInternal ? 'same site' : 'external'

    lines.push(`${number} ${link.linkText}  [${kind}]`)
    lines.push(`${INDENT}${link.absoluteUrl}`)
    for (const line of wrap(`"${link.contextSentence}"`, WIDTH - INDENT.length)) {
      lines.push(`${INDENT}${line}`)
    }
    lines.push('')
  })

  console.log(lines.join('\n'))
}

/*************************************************************
printError(url, message)
Functionality: Prints why an article couldn't be processed,
  in the same layout as printArticle
*************************************************************/
export function printError (url, message) {
  console.log([DIVIDER, url, DIVIDER, `Skipped: ${message}`, ''].join('\n'))
}

/*************************************************************
printTotals(results)
Functionality: Prints one closing line for the whole run
IN: array of articles (null for ones that failed)
*************************************************************/
export function printTotals (results) {
  const articles = results.filter(article => article !== null)
  const linkCount = articles.reduce((total, article) => total + article.links.length, 0)

  console.log(DIVIDER)
  console.log(`Done: ${articles.length} of ${results.length} articles processed, ${linkCount} source links found`)
}

// Breaks long text into lines no wider than width, splitting on spaces
function wrap (text, width) {
  const lines = []
  let line = ''

  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > width) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) lines.push(line)

  return lines
}
