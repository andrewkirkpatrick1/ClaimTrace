import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeUrl } from '../../src/url/normalizeUrl.js'

test('lower-cases the protocol and domain but not the path', () => {
  assert.equal(normalizeUrl('HTTPS://WWW.Example.COM/News/Story'), 'https://www.example.com/News/Story')
})

test('removes the #fragment', () => {
  assert.equal(normalizeUrl('https://example.com/a#comments'), 'https://example.com/a')
})

test('sorts query parameters', () => {
  assert.equal(normalizeUrl('https://example.com/a?b=2&a=1&c=3'), 'https://example.com/a?a=1&b=2&c=3')
})

test('removes a trailing slash from the path, but keeps the root slash', () => {
  assert.equal(normalizeUrl('https://example.com/news/story/'), 'https://example.com/news/story')
  assert.equal(normalizeUrl('https://example.com/'), 'https://example.com/')
  assert.equal(normalizeUrl('https://example.com'), 'https://example.com/')
})

test('different ways of writing the same page normalize to the same url', () => {
  const forms = [
    'https://www.example.com/news/story?a=1&b=2',
    'https://www.example.com/news/story/?b=2&a=1',
    'HTTPS://WWW.EXAMPLE.COM/news/story?a=1&b=2#top'
  ]
  assert.equal(new Set(forms.map(normalizeUrl)).size, 1)
})

test('returns null for invalid urls', () => {
  assert.equal(normalizeUrl('not a url'), null)
  assert.equal(normalizeUrl(''), null)
})
