import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startServer } from '../helpers.js'

// Point the cache at a temporary folder before the module reads the setting,
// so tests never touch the real .cache/
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimtrace-cache-test-'))
process.env.CLAIMTRACE_CACHE_DIR = cacheDir
const { getCachedHtml } = await import('../../src/fetch/htmlCache.js')
const { urlToFilename } = await import('../../src/fetch/urlToFilename.js')

let server

before(async () => {
  server = await startServer({
    '/article': { body: '<p>Fresh copy</p>' },
    '/old-address': { status: 301, headers: { Location: '/article' } },
    '/blocked': { status: 403, body: 'Forbidden' }
  })
})

after(async () => {
  await server.close()
  fs.rmSync(cacheDir, { recursive: true, force: true })
})

const requestsFor = urlPath => server.requests.filter(request => request.url === urlPath).length

test('first request downloads and saves the page, second one reads it from the cache', async () => {
  const url = server.url('/article')

  const first = await getCachedHtml(url)
  assert.equal(first.fromCache, false)
  assert.equal(first.html, '<p>Fresh copy</p>')

  const { filename } = urlToFilename(url)
  assert.ok(fs.existsSync(path.join(cacheDir, filename)), 'html file saved')
  assert.ok(fs.existsSync(path.join(cacheDir, filename.replace('.html', '.json'))), 'info file saved')

  const second = await getCachedHtml(url)
  assert.equal(second.fromCache, true)
  assert.equal(second.html, '<p>Fresh copy</p>')
  assert.equal(second.statusCode, 200)
  assert.equal(second.contentType, 'text/html; charset=utf-8')
  assert.equal(requestsFor('/article'), 1, 'the server should only be asked once')
})

test('the final url after a redirect is remembered in the cache', async () => {
  const url = server.url('/old-address')
  await getCachedHtml(url)
  const cached = await getCachedHtml(url)

  assert.equal(cached.fromCache, true)
  assert.equal(cached.requestedUrl, url)
  assert.equal(cached.finalUrl, server.url('/article'))
})

test('failed downloads are not cached', async () => {
  const url = server.url('/blocked')
  const first = await getCachedHtml(url)
  assert.equal(first.statusCode, 403)

  assert.ok(!fs.existsSync(path.join(cacheDir, urlToFilename(url).filename)))
  await getCachedHtml(url)
  assert.equal(requestsFor('/blocked'), 2, 'asked again because nothing was saved')
})

test('pages saved without an info file use the page\'s canonical url', async () => {
  const url = 'https://www.example.com/news/old-save?ref=home'
  const { filename } = urlToFilename(url)
  fs.writeFileSync(path.join(cacheDir, filename), '<link rel="canonical" href="https://www.example.com/news/old-save"><p>Saved before .json files existed</p>')

  const result = await getCachedHtml(url)
  assert.equal(result.fromCache, true)
  assert.equal(result.finalUrl, 'https://www.example.com/news/old-save')
})

test('without an info file or canonical link, the normalized url is used', async () => {
  const url = 'https://www.example.com/news/no-canonical/?b=2&a=1'
  fs.writeFileSync(path.join(cacheDir, urlToFilename(url).filename), '<p>No canonical link</p>')

  const result = await getCachedHtml(url)
  assert.equal(result.finalUrl, 'https://www.example.com/news/no-canonical?a=1&b=2')
})

test('invalid urls return an error instead of throwing', async () => {
  const result = await getCachedHtml('not a url')
  assert.match(result.error, /^Invalid URL/)
  assert.equal(result.html, null)
})
