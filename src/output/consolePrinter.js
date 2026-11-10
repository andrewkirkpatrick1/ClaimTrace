import { formatSummary } from '../extract/findSources.js'
import { FETCH_STATUS } from '../models/page.js'

const WIDTH = 100
const DIVIDER = '='.repeat(WIDTH)
const INDENT = '     '

/*************************************************************
printResult(result)
Functionality: Prints one processPage result: the full report for
  an article, or a one-line reason for a page that couldn't be used.

IN: { page, links, body, summary } from processPage
*************************************************************/
export function printResult (result) {
  const { page } = result

  if (page.fetchStatus === FETCH_STATUS.FAILED) {
    printError(page.requestedUrl, page.error)
  } else if (page.fetchStatus === FETCH_STATUS.NO_ARTICLE) {
    printError(page.url, 'no article body found')
  } else {
    printArticle(result)
  }
}

/*************************************************************
printArticle({ page, links, body, summary })
Functionality: Prints one article's source links in a readable list:
  a header with the url, title, site, author, date, how the body was
  found and the kept/skipped summary, then each link's text, url and
  the sentence around it.
*************************************************************/
export function printArticle ({ page, links, body, summary }) {
  const lines = [DIVIDER, page.url, DIVIDER]

  lines.push(`Title:     ${page.title ?? 'unknown'}`)
  lines.push(`Site:      ${page.siteName ?? 'unknown'}`)
  lines.push(`Author:    ${page.author ?? 'unknown'}`)
  lines.push(`Published: ${page.date ? `${page.date}  (from ${page.dateSource})` : 'unknown'}`)
  lines.push(`Body:      found by ${body.method}, ${body.text.length.toLocaleString()} characters`)
  if (body.method === 'paragraphs') {
    lines.push('Warning: page has no schema text, the body was guessed from its paragraphs')
  }
  if (!body.element) {
    lines.push('Warning: could not find the body element, links were searched across the page')
  }
  lines.push(`Links:     ${formatSummary(summary)}`)
  lines.push('')

  if (links.length === 0) {
    lines.push('  No source links found in the article body.')
    lines.push('')
  }

  links.forEach((link, index) => {
    const number = `${index + 1}.`.padStart(4)
    const kind = link.isInternal ? 'same site' : 'external'

    lines.push(`${number} ${link.linkText}  [${kind}]`)
    lines.push(`${INDENT}${link.target}`)
    for (const line of wrap(`"${link.contextSentence}"`, WIDTH - INDENT.length)) {
      lines.push(`${INDENT}${line}`)
    }
    lines.push('')
  })

  console.log(lines.join('\n'))
}

/*************************************************************
printError(url, message)
Functionality: Prints why a page couldn't be used, in the same
  layout as printArticle
*************************************************************/
export function printError (url, message) {
  console.log([DIVIDER, url, DIVIDER, `Skipped: ${message}`, ''].join('\n'))
}

/*************************************************************
printTotals(results)
Functionality: Prints one closing line for the whole run
IN: array of processPage results
*************************************************************/
export function printTotals (results) {
  const articles = results.filter(result => result.page.fetchStatus === FETCH_STATUS.OK)
  const linkCount = articles.reduce((total, result) => total + result.links.length, 0)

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
