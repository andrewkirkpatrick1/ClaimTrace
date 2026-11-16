import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crawlToJson, writeCrawlJson } from '../../src/output/jsonWriter.js'
import { crawl } from '../../src/crawl/crawler.js'
import { createFetchResult } from '../../src/fetch/httpClient.js'
import { articleHtml, allowAllRobots, noWaiting } from '../helpers.js'

// A real crawl result from a tiny fake web: start -> story (ok), gone (404), a tweet (out of scope)
async function sampleCrawl () {
  const web = {
    'https://a.example/start': articleHtml('Start', ['https://b.example/story', 'https://c.example/gone', 'https://x.com/someone/status/1']),
    'https://b.example/story': articleHtml('Story')
  }
  const getHtml = async url => {
    const result = createFetchResult(url)
    result.finalUrl = url
    if (web[url]) {
      result.statusCode = 200
      result.html = web[url]
    } else {
      result.statusCode = 404
      result.error = 'Response failed: 404 Not Found'
    }
    return result
  }
  return crawl('https://a.example/start', { maxDepth: 1, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })
}

test('the JSON reads back as exactly the crawl result', async () => {
  const result = await sampleCrawl()
  // deepEqual would fail if anything were lost on the way, like an undefined value or a Date
  assert.deepEqual(JSON.parse(crawlToJson(result)), result)
})

test('the JSON has only investigation, pages and links', async () => {
  const result = await sampleCrawl()
  const parsed = JSON.parse(crawlToJson({ ...result, somethingElse: 1 }))

  assert.deepEqual(Object.keys(parsed), ['investigation', 'pages', 'links'])
  assert.equal(parsed.investigation.status, 'done')
  assert.deepEqual(parsed.pages.map(page => page.fetchStatus), ['ok', 'outOfScope', 'ok', 'failed'])
})

test('every link points at pages in the file by their url', async () => {
  const { pages, links } = JSON.parse(crawlToJson(await sampleCrawl()))
  const urls = new Set(pages.map(page => page.url))

  assert.equal(links.length, 3)
  for (const link of links) {
    assert.ok(urls.has(link.source), link.source)
    assert.ok(urls.has(link.target), link.target)
  }
})

test('the JSON is indented and ends with a newline', async () => {
  const text = crawlToJson(await sampleCrawl())
  assert.match(text, /^\{\n {2}"investigation": \{\n {4}"startUrl": "https:\/\/a\.example\/start",/)
  assert.ok(text.endsWith('}\n'))
})

test('writeCrawlJson writes the file, replacing one that is already there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimtrace-json-test-'))
  const file = path.join(dir, 'crawl.json')
  fs.writeFileSync(file, 'old contents')

  const result = await sampleCrawl()
  await writeCrawlJson(file, result)
  const written = fs.readFileSync(file, 'utf-8')
  fs.rmSync(dir, { recursive: true, force: true })

  assert.equal(written, crawlToJson(result))
})

test('writeCrawlJson throws when the folder doesn\'t exist', async () => {
  const result = await sampleCrawl()
  await assert.rejects(writeCrawlJson(path.join(os.tmpdir(), 'claimtrace-no-such-folder', 'crawl.json'), result), { code: 'ENOENT' })
})
