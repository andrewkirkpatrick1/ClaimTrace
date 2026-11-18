import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseHtml } from '../src/extract/parseHtml.js'
import { crawl } from '../src/crawl/crawler.js'
import { createFetchResult } from '../src/fetch/httpClient.js'

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

// Reads tests/fixtures/<name> as a string
export function readFixture (name) {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf-8')
}

// Reads and parses tests/fixtures/<name> into a cheerio doc
export function loadFixture (name) {
  return parseHtml(readFixture(name))
}

/*************************************************************
startServer(routes)
Starts a local web server on a free port so fetch code can be tested
without the internet.

routes: { '/path': { status, headers, body } } or { '/path': (req, res) => {} }
Unknown paths return 404.

Returns { url(path), requests, close() }
  url('/x')  -> 'http://127.0.0.1:<port>/x'
  requests   -> every request received: { url, headers }
*************************************************************/
export async function startServer (routes = {}) {
  const requests = []

  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers })
    const route = routes[req.url]

    if (typeof route === 'function') return route(req, res)
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      return res.end('not found')
    }

    res.writeHead(route.status ?? 200, { 'Content-Type': 'text/html; charset=utf-8', ...route.headers })
    res.end(route.body ?? '')
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  return {
    url: urlPath => `http://127.0.0.1:${port}${urlPath}`,
    requests,
    close: () => new Promise(resolve => {
      server.closeAllConnections() // fetch keeps connections open, which would stop close() finishing
      server.close(resolve)
    })
  }
}

// A url on a port nothing is listening on, so requests to it fail to connect
export async function unreachableUrl () {
  const server = await startServer()
  const url = server.url('/')
  await server.close()
  return url
}

/*************************************************************
articleHtml(title, targets)
Builds a small article page that links to each url in targets, one
link per paragraph, with schema.org articleBody text so findBody finds
it. Used to build fake "webs" of pages for crawler tests.
*************************************************************/
export function articleHtml (title, targets = []) {
  const paragraphs = targets.length > 0
    ? targets.map((target, index) => `The ${title} story leans on source number ${index + 1} for its main claim, <a href="${target}">see source ${index + 1}</a> for the details.`)
    : [`The ${title} story has no sources at all and only describes what happened in plain words.`]

  const articleBody = paragraphs.map(paragraph => paragraph.replace(/<[^>]+>/g, '')).join(' ')
  const schema = JSON.stringify({ '@type': 'NewsArticle', headline: title, articleBody })

  return `<!doctype html><html><head><title>${title}</title>
<script type="application/ld+json">${schema}</script></head>
<body><article><div class="story">${paragraphs.map(paragraph => `<p>${paragraph}</p>`).join('')}</div></article></body></html>`
}

/*************************************************************
allowAllRobots
A robots checker (see src/crawl/robotsChecker.js) that allows every
url without downloading anything. Crawler tests that aren't about
robots.txt pass it, so they never try to reach a real site.
*************************************************************/
export const allowAllRobots = Object.freeze({
  check: async () => ({ allowed: true, crawlDelay: null })
})

/*************************************************************
noWaiting
A rate limiter (see src/crawl/rateLimiter.js) that never waits.
Crawler tests that aren't about rate limiting pass it, so they don't
really sleep between pages on the same host.
*************************************************************/
export const noWaiting = Object.freeze({
  wait: async () => 0,
  record: () => {}
})

/*************************************************************
fakeGetHtml(web)
A getHtml (see src/fetch/httpClient.js) that answers from a fake
web instead of the internet: web is { url: html }. A url that's in
it answers 200 with its html, any other 404. Nothing redirects.
*************************************************************/
export function fakeGetHtml (web) {
  return async url => {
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
}

/*************************************************************
gatedGetHtml(getHtml)
Wraps a getHtml so every request is held until the test lets it
through, so a test can look at a crawl (or the server) part way.

  gate.getHtml            the getHtml to give the crawler
  await gate.requested()  waits until a request is being held
  gate.release()          lets the oldest held request through
  gate.maxAtOnce          the most requests ever in progress together
*************************************************************/
export function gatedGetHtml (getHtml) {
  const held = [] //       resolve functions of the held requests
  const lookingFor = [] // resolve functions of tests waiting for a request
  let inProgress = 0
  const gate = {
    maxAtOnce: 0,
    getHtml: async url => {
      inProgress++
      gate.maxAtOnce = Math.max(gate.maxAtOnce, inProgress)
      await new Promise(resolve => {
        held.push(resolve)
        lookingFor.shift()?.()
      })
      try {
        return await getHtml(url)
      } finally {
        inProgress--
      }
    },
    requested: () => new Promise(resolve => held.length > 0 ? resolve() : lookingFor.push(resolve)),
    release: () => held.shift()()
  }
  return gate
}

// Lets every held request through, one at a time, until the crawl runner
// (src/server/crawlRunner.js) has nothing left to do
export async function letEverythingThrough (gate, runner) {
  const idle = runner.idle().then(() => false)
  while (await Promise.race([gate.requested().then(() => true), idle])) gate.release()
}

/*************************************************************
sampleCrawl()
A real crawl result (from crawl()) over a tiny fake web, for tests
that need one to save or write out:

  a.example/start  (ok)   -> b.example/story  (ok, another site)
                          -> c.example/gone   (404, failed)
                          -> x.com/...        (out of scope, not fetched)
                          -> a.example/more   (ok, same site)

Pages come out in the order: start, x.com, story, gone, more (the
x.com page is recorded as soon as it's found).
*************************************************************/
export async function sampleCrawl () {
  const getHtml = fakeGetHtml({
    'https://a.example/start': articleHtml('Start', [
      'https://b.example/story',
      'https://c.example/gone',
      'https://x.com/someone/status/1',
      'https://a.example/more'
    ]),
    'https://b.example/story': articleHtml('Story'),
    'https://a.example/more': articleHtml('More')
  })
  return crawl('https://a.example/start', { maxDepth: 1, getHtml, robots: allowAllRobots, rateLimiter: noWaiting })
}
