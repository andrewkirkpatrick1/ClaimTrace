import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveUrl } from '../../src/extract/resolveUrl.js'

const PAGE = 'https://www.example.com/news/story'

test('resolveUrl turns relative links into full urls', () => {
  assert.equal(resolveUrl('/politics/vote', PAGE), 'https://www.example.com/politics/vote')
  assert.equal(resolveUrl('other-story', PAGE), 'https://www.example.com/news/other-story')
  assert.equal(resolveUrl('//cdn.example.net/file', PAGE), 'https://cdn.example.net/file')
})

test('resolveUrl keeps full http and https urls', () => {
  assert.equal(resolveUrl('http://site.example/a', PAGE), 'http://site.example/a')
  assert.equal(resolveUrl('https://site.example/a?b=1', PAGE), 'https://site.example/a?b=1')
})

test('resolveUrl returns null for links that are not web pages', () => {
  for (const href of ['mailto:tips@example.com', 'javascript:void(0)', 'tel:5551234', 'ftp://files.example.com/x']) {
    assert.equal(resolveUrl(href, PAGE), null, href)
  }
})

test('resolveUrl returns null for broken hrefs', () => {
  assert.equal(resolveUrl('http://[broken', PAGE), null)
})
