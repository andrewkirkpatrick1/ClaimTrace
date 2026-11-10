import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHtml } from '../../src/extract/parseHtml.js'
import { findBody } from '../../src/extract/findBody.js'
import { loadFixture } from '../helpers.js'

test('regular article: uses the schema text and finds the body div', () => {
  const doc = loadFixture('article.html')
  const body = findBody(doc)

  assert.equal(body.method, 'schema')
  assert.ok(body.text.startsWith('The city council voted 7-2'))
  assert.ok(body.element.is('div.article-body'), 'container should be div.article-body')
})

test('live blog: adds every post\'s text and finds the wrapper around the posts', () => {
  const body = findBody(loadFixture('live-blog.html'))

  assert.equal(body.method, 'schema')
  assert.equal(body.text, [
    'Live storm updates.',
    'Power is out for more than 300,000 customers in Florida, according to PowerOutage.us.',
    'The river is expected to crest on Friday, NOAA river gauges show.',
    'Officials urged residents to stay off the roads overnight, the fire department said.'
  ].join('\n\n'))
  assert.ok(body.element.is('div.posts'), 'container should hold all posts, not just one')
})

test('no schema: finds the body from long paragraphs, ignoring nav, footer and link lists', () => {
  const body = findBody(loadFixture('no-schema.html'))

  assert.equal(body.method, 'paragraphs')
  assert.ok(body.element.is('div.story'))

  const paragraphs = body.text.split('\n\n')
  assert.equal(paragraphs.length, 3)
  assert.ok(paragraphs[0].startsWith('The old bridge was closed'))
  assert.ok(!body.text.includes('Copyright'), 'footer text should not be included')
  assert.ok(!body.text.includes('headline link'), 'mostly-link paragraphs should not be included')
})

test('returns null for a page with no article', () => {
  assert.equal(findBody(loadFixture('not-article.html')), null)
})

test('schema text with no matching paragraphs still returns the text, with no element', () => {
  const html = '<script type="application/ld+json">{"@type": "NewsArticle", "articleBody": "Text that is not on the page anywhere at all."}</script><p>Something else entirely, nothing like the schema.</p>'
  const body = findBody(parseHtml(html))

  assert.equal(body.method, 'schema')
  assert.equal(body.text, 'Text that is not on the page anywhere at all.')
  assert.equal(body.element, null)
})

test('ignores empty articleBody values', () => {
  const html = '<script type="application/ld+json">{"@type": "NewsArticle", "articleBody": "   "}</script>'
  assert.equal(findBody(parseHtml(html)), null)
})
