import { test } from 'node:test'
import assert from 'node:assert/strict'
import { urlToFilename } from '../../src/fetch/urlToFilename.js'

const filenameOf = url => urlToFilename(url).filename

test('file name is the domain with dots as underscores, then a sha256 hash', () => {
  assert.match(filenameOf('https://www.example.com/news/story'), /^www_example_com-[0-9a-f]{64}\.html$/)
})

test('urls that point to the same page get the same file name', () => {
  const base = filenameOf('https://www.example.com/news/story?a=1&b=2')

  assert.equal(filenameOf('https://www.example.com/news/story?b=2&a=1'), base, 'query order')
  assert.equal(filenameOf('https://www.example.com/news/story/?a=1&b=2'), base, 'trailing slash')
  assert.equal(filenameOf('https://www.example.com/news/story?a=1&b=2#comments'), base, '#fragment')
  assert.equal(filenameOf('HTTPS://WWW.EXAMPLE.COM/news/story?a=1&b=2'), base, 'upper-case protocol and domain')
})

test('different pages get different file names', () => {
  assert.notEqual(filenameOf('https://www.example.com/news/a'), filenameOf('https://www.example.com/news/b'))
  assert.notEqual(filenameOf('https://www.example.com/news/a'), filenameOf('https://www.example.com/news/a?id=2'))
})

test('the path is case-sensitive (servers can treat /A and /a as different pages)', () => {
  assert.notEqual(filenameOf('https://www.example.com/News'), filenameOf('https://www.example.com/news'))
})

test('returns the normalized url alongside the file name', () => {
  const result = urlToFilename('https://WWW.Example.com/news/story/?b=2&a=1#top')
  assert.equal(result.success, true)
  assert.equal(result.normalizedUrl, 'https://www.example.com/news/story?a=1&b=2')
  assert.equal(result.error, null)
})

test('invalid urls return success: false with an error', () => {
  const result = urlToFilename('not a url')
  assert.equal(result.success, false)
  assert.equal(result.filename, null)
  assert.match(result.error, /^Invalid URL/)
})
