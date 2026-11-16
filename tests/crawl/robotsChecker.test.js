import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRobotsChecker, fetchRobotsTxt, ROBOTS_LIMITS, MAX_CRAWL_DELAY_SECONDS } from '../../src/crawl/robotsChecker.js'
import { startServer } from '../helpers.js'

// A getRobotsTxt that answers from a table of robots.txt urls, and records every request
function fakeGetRobotsTxt (responses) {
  const requests = []
  const getRobotsTxt = async url => {
    requests.push(url)
    const response = responses[url] ?? { statusCode: 404, error: 'Response failed: 404 Not Found' }
    return { statusCode: 200, text: null, error: null, ...response }
  }
  return { getRobotsTxt, requests }
}

const file = text => ({ statusCode: 200, text })

test('allows and blocks urls by the site\'s rules', async () => {
  const { getRobotsTxt } = fakeGetRobotsTxt({
    'https://news.example/robots.txt': file('User-agent: *\nDisallow: /private/\nCrawl-delay: 2')
  })
  const robots = createRobotsChecker({ getRobotsTxt })

  assert.deepEqual(await robots.check('https://news.example/story'), { allowed: true, crawlDelay: 2 })
  assert.deepEqual(await robots.check('https://news.example/private/memo'), {
    allowed: false,
    reason: 'Blocked by robots.txt (Disallow: /private/)'
  })
})

test('uses the ClaimTraceBot group when there is one', async () => {
  const { getRobotsTxt } = fakeGetRobotsTxt({
    'https://news.example/robots.txt': file('User-agent: *\nDisallow: /\n\nUser-agent: ClaimTraceBot\nDisallow: /private')
  })
  const robots = createRobotsChecker({ getRobotsTxt })

  assert.equal((await robots.check('https://news.example/story')).allowed, true)
  assert.equal((await robots.check('https://news.example/private')).allowed, false)
})

test('matches the query string too', async () => {
  const { getRobotsTxt } = fakeGetRobotsTxt({ 'https://news.example/robots.txt': file('User-agent: *\nDisallow: /*?print=') })
  const robots = createRobotsChecker({ getRobotsTxt })

  assert.equal((await robots.check('https://news.example/story?print=1')).allowed, false)
  assert.equal((await robots.check('https://news.example/story?page=2')).allowed, true)
})

test('downloads each site\'s robots.txt only once', async () => {
  const { getRobotsTxt, requests } = fakeGetRobotsTxt({})
  const robots = createRobotsChecker({ getRobotsTxt })

  await robots.check('https://a.example/1')
  await robots.check('https://a.example/2')
  await robots.check('https://b.example/1')
  await robots.check('https://a.example/3?x=1')

  assert.deepEqual(requests, ['https://a.example/robots.txt', 'https://b.example/robots.txt'])
})

test('two checks for the same site at the same time share one download', async () => {
  const { getRobotsTxt, requests } = fakeGetRobotsTxt({})
  const robots = createRobotsChecker({ getRobotsTxt })

  // Neither has finished when the other starts
  await Promise.all([robots.check('https://a.example/1'), robots.check('https://a.example/2')])
  assert.equal(requests.length, 1)
})

test('http, https, www and other ports are different sites', async () => {
  const { getRobotsTxt, requests } = fakeGetRobotsTxt({})
  const robots = createRobotsChecker({ getRobotsTxt })

  for (const url of ['https://a.example/x', 'http://a.example/x', 'https://www.a.example/x', 'https://a.example:8443/x']) {
    await robots.check(url)
  }
  assert.deepEqual(requests, [
    'https://a.example/robots.txt',
    'http://a.example/robots.txt',
    'https://www.a.example/robots.txt',
    'https://a.example:8443/robots.txt'
  ])
})

test('no robots.txt, or any other 4xx, means everything is allowed', async () => {
  for (const statusCode of [404, 410, 401, 403]) {
    const { getRobotsTxt } = fakeGetRobotsTxt({
      'https://a.example/robots.txt': { statusCode, error: `Response failed: ${statusCode}` }
    })
    const robots = createRobotsChecker({ getRobotsTxt })
    assert.deepEqual(await robots.check('https://a.example/anything'), { allowed: true, crawlDelay: null }, String(statusCode))
  }
})

test('a 5xx or 429 robots.txt skips the whole site', async () => {
  for (const statusCode of [500, 503, 429]) {
    const { getRobotsTxt } = fakeGetRobotsTxt({
      'https://a.example/robots.txt': { statusCode, error: `Response failed: ${statusCode}` }
    })
    const robots = createRobotsChecker({ getRobotsTxt })
    assert.deepEqual(await robots.check('https://a.example/story'), {
      allowed: false,
      reason: `Site skipped: robots.txt answered ${statusCode}`
    })
  }
})

test('a robots.txt that can\'t be downloaded skips the whole site', async () => {
  const { getRobotsTxt } = fakeGetRobotsTxt({
    'https://down.example/robots.txt': { statusCode: null, error: 'Fetch failed: site not found (ENOTFOUND)' },
    'https://slow.example/robots.txt': { statusCode: null, error: 'Timed out after 10 s' },
    'https://huge.example/robots.txt': { statusCode: 200, error: 'Page too large: over 512,000 bytes' }
  })
  const robots = createRobotsChecker({ getRobotsTxt })

  assert.equal((await robots.check('https://down.example/a')).reason, 'Site skipped: robots.txt couldn\'t be read (Fetch failed: site not found (ENOTFOUND))')
  assert.equal((await robots.check('https://slow.example/a')).reason, 'Site skipped: robots.txt couldn\'t be read (Timed out after 10 s)')
  assert.equal((await robots.check('https://huge.example/a')).reason, 'Site skipped: robots.txt couldn\'t be read (Page too large: over 512,000 bytes)')
})

test('a getRobotsTxt that throws skips the site instead of crashing', async () => {
  const robots = createRobotsChecker({ getRobotsTxt: async () => { throw new Error('boom') } })
  assert.deepEqual(await robots.check('https://a.example/x'), { allowed: false, reason: 'Site skipped: robots.txt couldn\'t be read (boom)' })
})

test('a Crawl-delay up to 10 s is passed on; a longer one skips the whole site', async () => {
  const { getRobotsTxt } = fakeGetRobotsTxt({
    'https://ten.example/robots.txt': file('User-agent: *\nCrawl-delay: 10'),
    'https://thirty.example/robots.txt': file('User-agent: *\nDisallow: /private\nCrawl-delay: 30')
  })
  const robots = createRobotsChecker({ getRobotsTxt })

  assert.equal(MAX_CRAWL_DELAY_SECONDS, 10)
  assert.deepEqual(await robots.check('https://ten.example/story'), { allowed: true, crawlDelay: 10 })
  assert.deepEqual(await robots.check('https://thirty.example/story'), {
    allowed: false,
    reason: 'Site skipped: robots.txt asks for 30 s between requests, ClaimTrace waits at most 10 s'
  })
})

test('an invalid url is let through for processPage to record as failed', async () => {
  const { getRobotsTxt, requests } = fakeGetRobotsTxt({})
  const robots = createRobotsChecker({ getRobotsTxt })

  assert.deepEqual(await robots.check('not a url'), { allowed: true, crawlDelay: null })
  assert.deepEqual(requests, [])
})

/*************************************************************
fetchRobotsTxt, against a local server
*************************************************************/

test('fetchRobotsTxt reads robots.txt whatever its content type', async () => {
  const site = await startServer({
    '/robots.txt': { headers: { 'Content-Type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' }
  })
  const htmlSite = await startServer({
    // A "not found" page sent with a 200: read, and finds no rules
    '/robots.txt': { body: '<html><body><p>Page not found</p></body></html>' }
  })

  const robots = createRobotsChecker()
  const blocked = await robots.check(site.url('/private/x'))
  const anything = await robots.check(htmlSite.url('/private/x'))
  const headers = site.requests[0].headers
  await site.close()
  await htmlSite.close()

  assert.equal(blocked.allowed, false)
  assert.equal(anything.allowed, true)
  assert.match(headers.accept, /^text\/plain/)
  assert.match(headers['user-agent'], /^ClaimTraceBot\//)
})

test('fetchRobotsTxt stops at 500 KiB', async () => {
  const site = await startServer({ '/robots.txt': { body: '#'.repeat(ROBOTS_LIMITS.maxBytes + 1) } })
  const result = await fetchRobotsTxt(site.url('/robots.txt'))
  await site.close()

  assert.equal(ROBOTS_LIMITS.maxBytes, 512_000)
  assert.equal(result.error, 'Page too large: over 512,000 bytes')
})
