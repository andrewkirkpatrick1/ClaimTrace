import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHtml } from '../../src/extract/parseHtml.js'
import { findBody } from '../../src/extract/findBody.js'
import { findSources, formatSummary } from '../../src/extract/findSources.js'
import { loadFixture } from '../helpers.js'

const ARTICLE_URL = 'https://www.example.com/news/bridge-vote'

// Runs the real pipeline on the article fixture: find the body, then its links
function articleSources () {
  const doc = loadFixture('article.html')
  return findSources(doc, findBody(doc).element, ARTICLE_URL)
}

// Runs findSources on a small piece of html, searching the whole page
function sourcesIn (html, pageUrl = ARTICLE_URL) {
  return findSources(parseHtml(html), null, pageUrl)
}

test('keeps only the real source links, in page order', () => {
  const { links } = articleSources()

  assert.deepEqual(links.map(link => link.target), [
    'https://www.citygov.example/minutes/2026-09-23',
    'https://www.example.com/news/bridge-report', // relative link resolved, utm_ params removed
    'https://x.com/RepAnnSmith/status/123'
  ])
})

test('each link records its source page, text, context sentence and whether it is on the same site', () => {
  const [minutes, report, post] = articleSources().links

  assert.deepEqual(minutes, {
    source: ARTICLE_URL,
    target: 'https://www.citygov.example/minutes/2026-09-23',
    linkText: 'according to meeting minutes',
    contextSentence: 'The city council voted 7-2 on Tuesday to approve a new bridge over the river, according to meeting minutes.',
    isInternal: false
  })
  assert.equal(report.isInternal, true)
  assert.equal(post.isInternal, false)
})

test('context sentences are not cut off at abbreviations like "Sept." and "Rep."', () => {
  const [, report, post] = articleSources().links

  assert.equal(report.contextSentence, 'The vote followed a Sept. 12 report from the transportation department that found the old bridge unsafe.')
  assert.equal(post.contextSentence, 'Rep. Ann Smith wrote on X that the decision was overdue.')
})

test('summary counts every skipped link by reason', () => {
  const { summary } = articleSources()

  assert.deepEqual(summary, {
    found: 12,
    kept: 3,
    skipped: 9,
    skippedBy: {
      noText: 1,
      promo: 1,
      excludedArea: 1,
      notWebPage: 2,
      samePage: 1,
      excludedUrl: 2,
      duplicate: 1
    }
  })
})

test('only searches inside the container: header, aside and footer links are not even counted', () => {
  const { links } = articleSources()
  const urls = links.map(link => link.target)

  for (const outside of ['/politics', 'other-story', '/about', '/privacy']) {
    assert.ok(!urls.some(url => url.includes(outside)), `${outside} should not be found`)
  }
})

test('without a container, falls back to <article> and still skips the related-stories aside', () => {
  const doc = loadFixture('article.html')
  const { links, summary } = findSources(doc, null, ARTICLE_URL)

  assert.equal(links.length, 3)
  assert.equal(summary.found, 13) // the 12 body links plus the aside's link
  assert.equal(summary.skippedBy.excludedArea, 2)
})

test('live blog: finds links across all posts', () => {
  const doc = loadFixture('live-blog.html')
  const { links } = findSources(doc, findBody(doc).element, 'https://news.example.org/live/storm')

  assert.deepEqual(links.map(link => link.linkText), ['PowerOutage.us', 'NOAA river gauges', 'fire department said'])
})

test('only links inside paragraphs count', () => {
  const { summary } = sourcesIn('<ul><li><a href="https://a.example/1">List link</a></li></ul><div><a href="https://a.example/2">Div link</a></div>')
  assert.equal(summary.found, 0)
})

test('samePage ignores the query string, trailing slash and www', () => {
  const { summary } = sourcesIn(`
    <p><a href="https://www.example.com/news/bridge-vote?post-id=42">Earlier update</a></p>
    <p><a href="https://example.com/news/bridge-vote/">Same page without www</a></p>
  `)
  assert.equal(summary.skippedBy.samePage, 2)
})

test('excludedUrl covers share buttons, app links, hidden emails and topic, tag and author pages', () => {
  const hrefs = [
    // Cloudflare hides email addresses behind this link: "[email protected]"
    'https://www.example.com/cdn-cgi/l/email-protection',
    'https://twitter.com/intent/tweet?text=hi',
    'https://x.com/intent/post?text=hi',
    'https://www.facebook.com/dialog/share?app_id=1',
    'https://example.onelink.me/abc',
    'https://www.example.com/tag/bridges',
    'https://www.example.com/topic/roads',
    'https://www.example.com/author/jane-doe'
  ]
  const html = hrefs.map((href, index) => `<p><a href="${href}">Link ${index}</a></p>`).join('')
  const { links, summary } = sourcesIn(html)

  assert.equal(links.length, 0)
  assert.equal(summary.skippedBy.excludedUrl, hrefs.length)
})

test('short all-caps text like an acronym is not treated as promo', () => {
  const { links } = sourcesIn('<p>Data from <a href="https://www.noaa.gov/">NOAA</a> shows the river rising.</p>')
  assert.equal(links.length, 1)
})

test('when the paragraph cannot be split, the whole paragraph is the context', () => {
  const { links } = sourcesIn('<p>no capital letters here so <a href="https://a.example/x">this link</a> sits in one long run-on line</p>')
  assert.equal(links[0].contextSentence, 'no capital letters here so this link sits in one long run-on line')
})

test('returns no links and zero counts for a page without paragraph links', () => {
  const { links, summary } = sourcesIn('<p>No links here.</p>')
  assert.deepEqual(links, [])
  assert.equal(summary.found, 0)
})

test('formatSummary lists only the reasons that happened', () => {
  assert.equal(formatSummary(articleSources().summary),
    'Kept 3 of 12 links (skipped 9: 1 noText, 1 promo, 1 excludedArea, 2 notWebPage, 1 samePage, 2 excludedUrl, 1 duplicate)')

  const nothingSkipped = { found: 2, kept: 2, skipped: 0, skippedBy: { noText: 0, duplicate: 0 } }
  assert.equal(formatSummary(nothingSkipped), 'Kept 2 of 2 links')
})
