import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shouldFollow } from '../../src/crawl/scope.js'

const reasonFor = url => shouldFollow(url).reason

test('follows ordinary web pages', () => {
  for (const url of [
    'https://www.cnn.com/2024/05/01/politics/story',
    'https://www.cdc.gov/flu/index.html',
    'https://example.org/'
  ]) {
    assert.deepEqual(shouldFollow(url), { follow: true }, url)
  }
})

test('skips social media, naming the site', () => {
  assert.deepEqual(shouldFollow('https://x.com/user/status/1'), { follow: false, reason: 'social media (x.com)' })
  assert.equal(reasonFor('https://twitter.com/user/status/1'), 'social media (twitter.com)')
  assert.equal(reasonFor('https://t.co/abc123'), 'social media (t.co)')
  assert.equal(reasonFor('https://www.facebook.com/page'), 'social media (facebook.com)')
  assert.equal(reasonFor('https://www.instagram.com/p/abc'), 'social media (instagram.com)')
  assert.equal(reasonFor('https://www.reddit.com/r/news'), 'social media (reddit.com)')
  assert.equal(reasonFor('https://www.tiktok.com/@user/video/1'), 'social media (tiktok.com)')
  assert.equal(reasonFor('https://www.youtube.com/watch?v=abc'), 'social media (youtube.com)')
  assert.equal(reasonFor('https://youtu.be/abc'), 'social media (youtu.be)')
})

test('a site matches all of its subdomains', () => {
  assert.equal(reasonFor('https://mobile.twitter.com/user'), 'social media (twitter.com)')
  assert.equal(reasonFor('https://m.facebook.com/page'), 'social media (facebook.com)')
  assert.equal(reasonFor('https://old.reddit.com/r/news'), 'social media (reddit.com)')
  assert.equal(reasonFor('https://WWW.X.COM/user'), 'social media (x.com)') // hosts aren't case sensitive
  assert.equal(reasonFor('https://x.com./user'), 'social media (x.com)') //    trailing dot, same host
})

test('look-alike domains are not matched', () => {
  for (const url of [
    'https://notx.com/story', //               ends in x.com, but isn't x.com
    'https://x.com.example.org/story', //      starts with x.com
    'https://myfacebook.com.au/story',
    'https://example.org/x.com/story', //      x.com in the path
    'https://example.org/?ref=twitter.com' //  x.com in the query
  ]) {
    assert.deepEqual(shouldFollow(url), { follow: true }, url)
  }
})

test('skips academic paper sites', () => {
  assert.equal(reasonFor('https://doi.org/10.1000/xyz123'), 'academic paper (doi.org)')
  assert.equal(reasonFor('https://dx.doi.org/10.1000/xyz123'), 'academic paper (doi.org)')
  assert.equal(reasonFor('https://arxiv.org/abs/2401.00001'), 'academic paper (arxiv.org)')
  assert.equal(reasonFor('https://export.arxiv.org/abs/2401.00001'), 'academic paper (arxiv.org)')
})

test('skips urls whose path ends in .pdf', () => {
  assert.equal(reasonFor('https://www.example.gov/report.pdf'), 'pdf')
  assert.equal(reasonFor('https://www.example.gov/files/REPORT.PDF'), 'pdf')
  assert.equal(reasonFor('https://www.example.gov/report.pdf?download=1'), 'pdf')
  assert.equal(reasonFor('https://www.example.gov/report.pdf#page=4'), 'pdf')
})

test('.pdf anywhere but the end of the path is followed', () => {
  // Can't tell from the url; fetchHtml turns these away if they really are pdfs
  assert.deepEqual(shouldFollow('https://www.example.gov/viewer?file=report.pdf'), { follow: true })
  assert.deepEqual(shouldFollow('https://www.example.gov/report.pdf/summary'), { follow: true })
  assert.deepEqual(shouldFollow('https://www.example.gov/pdfs'), { follow: true })
})

test('invalid urls are let through for processPage to record as failed', () => {
  assert.deepEqual(shouldFollow('not a url'), { follow: true })
  assert.deepEqual(shouldFollow(''), { follow: true })
})
