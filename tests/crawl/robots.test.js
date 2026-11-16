import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRobotsTxt, rulesFor, isAllowed } from '../../src/crawl/robots.js'

const disallow = pattern => ({ allow: false, pattern })
const allow = pattern => ({ allow: true, pattern })

// The decision for one path under a whole robots.txt file, as ClaimTraceBot
function decide (text, path) {
  return isAllowed(rulesFor(parseRobotsTxt(text), 'ClaimTraceBot').rules, path)
}

/*************************************************************
parseRobotsTxt
*************************************************************/

test('parses groups with their agents, rules and crawl delay', () => {
  const groups = parseRobotsTxt([
    'User-agent: ClaimTraceBot',
    'Disallow: /private/',
    'Allow: /private/press/',
    'Crawl-delay: 5',
    '',
    'User-agent: *',
    'Disallow: /search'
  ].join('\n'))

  assert.deepEqual(groups, [
    { agents: ['claimtracebot'], rules: [disallow('/private/'), allow('/private/press/')], crawlDelay: 5 },
    { agents: ['*'], rules: [disallow('/search')], crawlDelay: null }
  ])
})

test('user-agent lines in a row share one group; one after a rule starts a new group', () => {
  const groups = parseRobotsTxt([
    'User-agent: a',
    'User-agent: b',
    'Disallow: /x',
    'User-agent: c', // no blank line needed: a rule came before it
    'Disallow: /y'
  ].join('\n'))

  assert.deepEqual(groups.map(group => group.agents), [['a', 'b'], ['c']])
})

test('keys are case insensitive, and comments, blank and unknown lines are ignored', () => {
  const groups = parseRobotsTxt([
    '# robots.txt for example.org',
    'USER-AGENT: *   # everyone',
    'DisAllow: /a # not /b',
    'Sitemap: https://example.org/sitemap.xml',
    'Host: example.org',
    'this line has no colon',
    '',
    'disallow: /c'
  ].join('\n'))

  assert.deepEqual(groups, [{ agents: ['*'], rules: [disallow('/a'), disallow('/c')], crawlDelay: null }])
})

test('handles \\r\\n line endings and a byte order mark', () => {
  const groups = parseRobotsTxt('﻿User-agent: *\r\nDisallow: /a\r\nDisallow: /b\rDisallow: /c')
  assert.deepEqual(groups, [{ agents: ['*'], rules: [disallow('/a'), disallow('/b'), disallow('/c')], crawlDelay: null }])
})

test('rules before any user-agent line are ignored', () => {
  assert.deepEqual(parseRobotsTxt('Disallow: /\nUser-agent: *\nDisallow: /a'), [
    { agents: ['*'], rules: [disallow('/a')], crawlDelay: null }
  ])
})

test('an empty Disallow blocks nothing', () => {
  assert.deepEqual(parseRobotsTxt('User-agent: *\nDisallow:'), [{ agents: ['*'], rules: [], crawlDelay: null }])
})

test('agent names are matched without their version', () => {
  assert.deepEqual(parseRobotsTxt('User-agent: ClaimTraceBot/1.0\nDisallow: /')[0].agents, ['claimtracebot'])
})

test('crawl delay accepts decimals and ignores values that aren\'t numbers', () => {
  const delayOf = value => parseRobotsTxt(`User-agent: *\nCrawl-delay: ${value}`)[0].crawlDelay
  assert.equal(delayOf('2.5'), 2.5)
  assert.equal(delayOf('soon'), null)
  assert.equal(delayOf('-1'), null)
  assert.equal(delayOf(''), null)
})

test('an empty file has no groups', () => {
  assert.deepEqual(parseRobotsTxt(''), [])
  // A site answering /robots.txt with an html page: no "key: value" lines that mean anything
  assert.deepEqual(parseRobotsTxt('<html><body><p>Not found: sorry</p></body></html>'), [])
})

/*************************************************************
rulesFor
*************************************************************/

test('a ClaimTraceBot group is used instead of the * group, not as well as it', () => {
  const groups = parseRobotsTxt('User-agent: *\nDisallow: /\n\nUser-agent: claimtracebot\nDisallow: /private')
  assert.deepEqual(rulesFor(groups, 'ClaimTraceBot'), { rules: [disallow('/private')], crawlDelay: null })
})

test('the * group is used when no group names ClaimTraceBot', () => {
  const groups = parseRobotsTxt('User-agent: Googlebot\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\nCrawl-delay: 3')
  assert.deepEqual(rulesFor(groups, 'ClaimTraceBot'), { rules: [disallow('/b')], crawlDelay: 3 })
})

test('several groups for the same crawler are combined, using the longest crawl delay', () => {
  const groups = parseRobotsTxt([
    'User-agent: ClaimTraceBot', 'Disallow: /a', 'Crawl-delay: 2', '',
    'User-agent: *', 'Disallow: /', '',
    'User-agent: ClaimTraceBot', 'Disallow: /b', 'Crawl-delay: 4'
  ].join('\n'))
  assert.deepEqual(rulesFor(groups, 'ClaimTraceBot'), { rules: [disallow('/a'), disallow('/b')], crawlDelay: 4 })
})

test('no group for ClaimTraceBot or * means no rules', () => {
  const groups = parseRobotsTxt('User-agent: Googlebot\nDisallow: /')
  assert.deepEqual(rulesFor(groups, 'ClaimTraceBot'), { rules: [], crawlDelay: null })
})

/*************************************************************
isAllowed
*************************************************************/

test('a pattern matches every path that starts with it', () => {
  const rules = [disallow('/news')]
  assert.equal(isAllowed(rules, '/news').allowed, false)
  assert.equal(isAllowed(rules, '/news/story').allowed, false)
  assert.equal(isAllowed(rules, '/newsletter').allowed, false) // starts with /news too
  assert.equal(isAllowed(rules, '/sport/news').allowed, true) //  only from the start
})

test('paths are case sensitive', () => {
  assert.equal(isAllowed([disallow('/News')], '/news').allowed, true)
})

test('no matching rule means allowed', () => {
  assert.deepEqual(isAllowed([disallow('/private')], '/public'), { allowed: true, rule: null })
  assert.deepEqual(isAllowed([], '/anything'), { allowed: true, rule: null })
})

test('the longest matching pattern wins, wherever it is in the file', () => {
  const rules = [allow('/private/press/'), disallow('/private/')]
  assert.deepEqual(isAllowed(rules, '/private/press/release'), { allowed: true, rule: allow('/private/press/') })
  assert.deepEqual(isAllowed(rules, '/private/notes'), { allowed: false, rule: disallow('/private/') })

  // the other way round: a longer Disallow inside an Allow
  const reversed = [disallow('/docs/drafts'), allow('/docs')]
  assert.equal(isAllowed(reversed, '/docs/drafts/1').allowed, false)
  assert.equal(isAllowed(reversed, '/docs/final').allowed, true)
})

test('allow wins when an allow and a disallow match with the same length', () => {
  assert.equal(isAllowed([disallow('/page'), allow('/page')], '/page').allowed, true)
  assert.equal(isAllowed([allow('/page'), disallow('/page')], '/page').allowed, true)
})

test('* matches any characters', () => {
  const rules = [disallow('/*/print')]
  assert.equal(isAllowed(rules, '/2026/print').allowed, false)
  assert.equal(isAllowed(rules, '/a/b/print/page').allowed, false)
  assert.equal(isAllowed(rules, '/print').allowed, true) // needs something between the slashes

  assert.equal(isAllowed([disallow('/*')], '/anything').allowed, false)
})

test('$ at the end means the path must end there', () => {
  const rules = [disallow('/*.json$')]
  assert.equal(isAllowed(rules, '/data/feed.json').allowed, false)
  assert.equal(isAllowed(rules, '/data/feed.json?v=2').allowed, true)
  assert.equal(isAllowed(rules, '/data/feed.jsonp').allowed, true)

  assert.equal(isAllowed([disallow('/$')], '/').allowed, false) //       only the homepage
  assert.equal(isAllowed([disallow('/$')], '/story').allowed, true)
})

test('the query string is part of the path that is matched', () => {
  const rules = [disallow('/search?')]
  assert.equal(isAllowed(rules, '/search?q=bridge').allowed, false)
  assert.equal(isAllowed(rules, '/search').allowed, true)
  assert.equal(isAllowed([disallow('/*?print=1')], '/story?print=1').allowed, false)
})

test('other regular expression characters in a pattern are matched literally', () => {
  assert.equal(isAllowed([disallow('/a.b')], '/axb').allowed, true)
  assert.equal(isAllowed([disallow('/a.b')], '/a.b').allowed, false)
  assert.equal(isAllowed([disallow('/(x)+')], '/(x)+/y').allowed, false)
})

test('/robots.txt is always allowed', () => {
  assert.equal(isAllowed([disallow('/')], '/robots.txt').allowed, true)
})

test('a whole file: everything blocked except what is allowed', () => {
  const text = 'User-agent: *\nDisallow: /\nAllow: /news/'
  assert.equal(decide(text, '/news/2026/story').allowed, true)
  assert.equal(decide(text, '/opinion/column').allowed, false)
  assert.equal(decide(text, '/').allowed, false)
})
