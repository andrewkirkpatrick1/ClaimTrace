import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHtml } from '../../src/extract/parseHtml.js'
import { extractMetadata } from '../../src/extract/metadata.js'
import { loadFixture } from '../helpers.js'

function schema (json) {
  return `<script type="application/ld+json">${JSON.stringify(json)}</script>`
}

test('reads everything from the schema when it is there', () => {
  const metadata = extractMetadata(loadFixture('article.html'), 'https://www.example.com/news/bridge-vote')

  assert.deepEqual(metadata, {
    title: 'City council approves new bridge',
    titleSource: 'schema:headline',
    siteName: 'Example News',
    author: 'Jane Doe, John Roe',
    date: '2026-09-25T14:00:00.000Z', // 10:00 -04:00 converted to UTC
    dateSource: 'schema:datePublished'
  })
})

test('falls back to meta tags when there is no schema', () => {
  const metadata = extractMetadata(loadFixture('no-schema.html'), 'https://blog.example.net/2026/10/post')

  assert.equal(metadata.title, 'Why the old bridge closed') // first <h1>
  assert.equal(metadata.titleSource, 'h1')
  assert.equal(metadata.siteName, 'Example Blog')
  assert.equal(metadata.author, 'Sam Writer')
  assert.equal(metadata.date, '2026-10-02T09:30:00.000Z')
  assert.equal(metadata.dateSource, 'meta:article:published_time')
})

test('title falls back in order: og:title, twitter:title, h1, title', () => {
  const url = 'https://example.com/a'
  const head = '<meta property="og:title" content="OG"><meta name="twitter:title" content="Twitter">'

  assert.equal(extractMetadata(parseHtml(`${head}<h1>H1</h1><title>Title</title>`), url).title, 'OG')
  assert.equal(extractMetadata(parseHtml('<meta name="twitter:title" content="Twitter"><h1>H1</h1>'), url).titleSource, 'twitter:title')
  assert.equal(extractMetadata(parseHtml('<title>  Just   a title </title>'), url).title, 'Just a title')
})

test('prefers NewsArticle over a plain Article on the same page', () => {
  const html = schema({ '@type': 'Article', headline: 'Generic' }) + schema({ '@type': 'NewsArticle', headline: 'News' })
  assert.equal(extractMetadata(parseHtml(html), 'https://example.com/a').title, 'News')
})

test('reads live blog schema (LiveBlogPosting)', () => {
  const metadata = extractMetadata(loadFixture('live-blog.html'), 'https://news.example.org/live/storm')
  assert.equal(metadata.title, 'Storm live updates')
  assert.equal(metadata.author, 'Example Newsroom') // author given as a plain string
  assert.equal(metadata.date, '2026-10-09T07:00:00.000Z')
})

test('skips a date that is not a real date and uses the next source', () => {
  const html = schema({ '@type': 'NewsArticle', datePublished: 'last Tuesday' }) +
    '<meta property="article:published_time" content="2026-01-15">'
  const metadata = extractMetadata(parseHtml(html), 'https://example.com/a')

  assert.equal(metadata.date, '2026-01-15T00:00:00.000Z')
  assert.equal(metadata.dateSource, 'meta:article:published_time')
})

test('uses the domain (without www) as the site name when nothing else has one', () => {
  const metadata = extractMetadata(parseHtml('<p>hi</p>'), 'https://www.example.com/a')
  assert.equal(metadata.siteName, 'example.com')
})

test('missing values are null, never guessed', () => {
  const metadata = extractMetadata(parseHtml('<p>hi</p>'), 'https://example.com/a')
  assert.equal(metadata.title, null)
  assert.equal(metadata.titleSource, null)
  assert.equal(metadata.author, null)
  assert.equal(metadata.date, null)
  assert.equal(metadata.dateSource, null)
})
