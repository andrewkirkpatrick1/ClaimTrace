import { test } from 'node:test'
import assert from 'node:assert/strict'
import { processPage } from '../../src/pipeline/processPage.js'
import { createFetchResult } from '../../src/fetch/httpClient.js'
import { FETCH_STATUS } from '../../src/models/page.js'
import { readFixture } from '../helpers.js'

const ARTICLE_URL = 'https://www.example.com/news/bridge-vote'

// A fake getHtml that serves fixture pages, so no network is needed.
// pages: { requestedUrl: { fixture, finalUrl, statusCode, error, failure } }
function fakeGetHtml (pages) {
  return async url => {
    const result = createFetchResult(url)
    const page = pages[url]
    if (!page) {
      result.error = 'Fetch failed: getaddrinfo ENOTFOUND'
      return result
    }
    result.finalUrl = page.finalUrl ?? url
    result.statusCode = page.statusCode ?? 200
    result.error = page.error ?? null
    result.failure = page.failure ?? null
    result.html = page.fixture ? readFixture(page.fixture) : null
    return result
  }
}

test('an article comes back as an ok page with its links, body and summary', async () => {
  const getHtml = fakeGetHtml({ [ARTICLE_URL]: { fixture: 'article.html' } })
  const { page, links, body, summary } = await processPage(ARTICLE_URL, { getHtml })

  assert.equal(page.fetchStatus, FETCH_STATUS.OK)
  assert.equal(page.url, ARTICLE_URL)
  assert.equal(page.statusCode, 200)
  assert.equal(page.title, 'City council approves new bridge')
  assert.equal(page.date, '2026-09-25T14:00:00.000Z')
  assert.equal(links.length, 3)
  assert.ok(links.every(link => link.source === ARTICLE_URL))
  assert.equal(body.method, 'schema')
  assert.equal(summary.kept, 3)
})

test('depth is stored on the page', async () => {
  const getHtml = fakeGetHtml({ [ARTICLE_URL]: { fixture: 'article.html' } })
  const { page } = await processPage(ARTICLE_URL, { getHtml, depth: 2 })
  assert.equal(page.depth, 2)
})

test('after a redirect, the page and its links use the final url', async () => {
  const oldUrl = 'https://www.example.com/old-address'
  const getHtml = fakeGetHtml({ [oldUrl]: { fixture: 'article.html', finalUrl: ARTICLE_URL } })
  const { page, links } = await processPage(oldUrl, { getHtml })

  assert.equal(page.url, ARTICLE_URL)
  assert.equal(page.requestedUrl, oldUrl)
  assert.ok(links.every(link => link.source === ARTICLE_URL))
})

test('a page with no article is a noArticle page that still has its metadata', async () => {
  const url = 'https://blog.example.net/home'
  const getHtml = fakeGetHtml({ [url]: { fixture: 'not-article.html' } })
  const { page, links, body, summary } = await processPage(url, { getHtml })

  assert.equal(page.fetchStatus, FETCH_STATUS.NO_ARTICLE)
  assert.equal(page.siteName, 'blog.example.net') // metadata is still read
  assert.deepEqual(links, [])
  assert.equal(body, null)
  assert.equal(summary, null)
})

test('a page that can\'t be fetched is a failed page with the error and status code', async () => {
  const url = 'https://www.example.com/missing'
  const getHtml = fakeGetHtml({ [url]: { statusCode: 404, error: 'Response failed: 404 Not Found' } })
  const { page, links } = await processPage(url, { getHtml })

  assert.equal(page.fetchStatus, FETCH_STATUS.FAILED)
  assert.equal(page.statusCode, 404)
  assert.equal(page.error, 'Response failed: 404 Not Found')
  assert.equal(page.title, null)
  assert.deepEqual(links, [])
})

test('a site that can\'t be reached is a failed page with no status code', async () => {
  const { page } = await processPage('https://nowhere.example/a', { getHtml: fakeGetHtml({}) })

  assert.equal(page.fetchStatus, FETCH_STATUS.FAILED)
  assert.equal(page.statusCode, null)
  assert.equal(page.url, 'https://nowhere.example/a')
})

test('a page that took too long is a timedOut page', async () => {
  const getHtml = fakeGetHtml({ [ARTICLE_URL]: { statusCode: null, error: 'Timed out after 10 s', failure: FETCH_STATUS.TIMED_OUT } })
  const { page, links } = await processPage(ARTICLE_URL, { getHtml })

  assert.equal(page.fetchStatus, FETCH_STATUS.TIMED_OUT)
  assert.equal(page.error, 'Timed out after 10 s')
  assert.deepEqual(links, [])
})

test('a link to a pdf is a notHtml page', async () => {
  const url = 'https://www.example.gov/report.pdf'
  const getHtml = fakeGetHtml({ [url]: { error: 'Not a web page: application/pdf', failure: FETCH_STATUS.NOT_HTML } })
  const { page, links } = await processPage(url, { getHtml })

  assert.equal(page.fetchStatus, FETCH_STATUS.NOT_HTML)
  assert.equal(page.statusCode, 200)
  assert.equal(page.error, 'Not a web page: application/pdf')
  assert.deepEqual(links, [])
})

test('never throws: unexpected errors become a failed page', async () => {
  const getHtml = async () => { throw new Error('something broke') }
  const { page, links } = await processPage(ARTICLE_URL, { getHtml, depth: 1 })

  assert.equal(page.fetchStatus, FETCH_STATUS.FAILED)
  assert.equal(page.error, 'Unexpected error: something broke')
  assert.equal(page.depth, 1)
  assert.deepEqual(links, [])
})

test('fromCache says whether the html came from the dev cache', async () => {
  const fetched = await processPage(ARTICLE_URL, { getHtml: fakeGetHtml({ [ARTICLE_URL]: { fixture: 'article.html' } }) })
  assert.equal(fetched.fromCache, false)

  const cachedGetHtml = async url => ({ ...await fakeGetHtml({ [ARTICLE_URL]: { fixture: 'article.html' } })(url), fromCache: true })
  const cached = await processPage(ARTICLE_URL, { getHtml: cachedGetHtml })
  assert.equal(cached.fromCache, true)
  assert.equal(cached.page.fetchStatus, FETCH_STATUS.OK)

  const failed = await processPage('https://gone.example/', { getHtml: fakeGetHtml({}) })
  assert.equal(failed.fromCache, false)
})
