import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateInvestigationRequest, readInvestigationId, REQUEST_LIMITS } from '../../src/server/requestValidation.js'

// Each table row is [what's sent, what should come back]. The row itself is the
// assertion message, so a failing row says which input it was.

const ok = (url, depth) => ({ ok: true, request: { url, depth } })
const refused = error => ({ ok: false, error })

function checkAll (rows) {
  for (const [body, expected] of rows) {
    assert.deepEqual(validateInvestigationRequest(body), expected, JSON.stringify(body))
  }
}

test('a good request comes back with its url in standard form', () => {
  checkAll([
    [{ url: 'https://www.example.com/news/story', depth: 2 }, ok('https://www.example.com/news/story', 2)],
    [{ url: 'http://example.com/story', depth: 1 }, ok('http://example.com/story', 1)],
    [{ depth: 1, url: 'https://example.com/a' }, ok('https://example.com/a', 1)], // order doesn't matter
    // Lowercase scheme and host, the path kept as it is
    [{ url: 'HTTPS://WWW.Example.COM/News/Story', depth: 2 }, ok('https://www.example.com/News/Story', 2)],
    // A pasted url's surrounding spaces and line breaks are dropped
    [{ url: '  https://example.com/story\n', depth: 2 }, ok('https://example.com/story', 2)],
    // A bare domain gets its / and spaces are encoded
    [{ url: 'https://example.com', depth: 2 }, ok('https://example.com/', 2)],
    [{ url: 'https://example.com/a story', depth: 2 }, ok('https://example.com/a%20story', 2)],
    // Ports, query strings and fragments are kept (the crawler compares urls in its own way)
    [{ url: 'https://example.com:8443/a?id=7&page=2#comments', depth: 2 }, ok('https://example.com:8443/a?id=7&page=2#comments', 2)],
    // A non-English domain becomes its ASCII form
    [{ url: 'https://münchen.de/nachrichten', depth: 1 }, ok('https://xn--mnchen-3ya.de/nachrichten', 1)],
    // 2.0 in JSON is the number 2
    [JSON.parse('{"url": "https://example.com/a", "depth": 2.0}'), ok('https://example.com/a', 2)]
  ])
})

test('the body must be a JSON object', () => {
  const error = refused('The request body must be a JSON object, like {"url": "https://...", "depth": 2}')
  checkAll([null, [], [{ url: 'https://example.com/a', depth: 2 }], 'https://example.com/a', 2, true, undefined].map(body => [body, error]))
})

test('url must be there, and be text', () => {
  checkAll([
    [{ depth: 2 }, refused('"url" is missing: send the article\'s address, like {"url": "https://...", "depth": 2}')],
    [{ url: null, depth: 2 }, refused('"url" must be text, like "https://..."')],
    [{ url: 42, depth: 2 }, refused('"url" must be text, like "https://..."')],
    [{ url: ['https://example.com/a'], depth: 2 }, refused('"url" must be text, like "https://..."')],
    [{ url: { href: 'https://example.com/a' }, depth: 2 }, refused('"url" must be text, like "https://..."')]
  ])
})

test('url can\'t be empty or longer than 2048 characters', () => {
  const longest = 'https://example.com/' + 'a'.repeat(REQUEST_LIMITS.maxUrlLength - 'https://example.com/'.length)
  assert.equal(longest.length, 2048)

  checkAll([
    [{ url: '', depth: 2 }, refused('"url" is empty: send the article\'s address')],
    [{ url: '   \n ', depth: 2 }, refused('"url" is empty: send the article\'s address')],
    [{ url: longest, depth: 2 }, ok(longest, 2)],
    [{ url: longest + 'a', depth: 2 }, refused('"url" is too long (2049 characters, the most is 2048)')],
    // Measured after trimming, so spaces around a url that fits don't count
    [{ url: ` ${longest} `, depth: 2 }, ok(longest, 2)]
  ])
})

test('url must be a full web address', () => {
  const notFull = refused('"url" isn\'t a full web address: it should start with http:// or https://, like https://www.example.com/story')
  checkAll([
    [{ url: 'example.com/story', depth: 2 }, notFull],
    [{ url: 'www.example.com', depth: 2 }, notFull],
    [{ url: 'not a url', depth: 2 }, notFull],
    [{ url: 'http://', depth: 2 }, notFull],
    [{ url: '//example.com/story', depth: 2 }, notFull]
  ])
})

test('url must be an http or https page', () => {
  const startsWith = scheme => refused(`"url" must start with http:// or https:// (this one starts with "${scheme}")`)
  checkAll([
    [{ url: 'javascript:alert(1)', depth: 2 }, startsWith('javascript:')],
    [{ url: 'file:///etc/passwd', depth: 2 }, startsWith('file:')],
    [{ url: 'ftp://example.com/file.txt', depth: 2 }, startsWith('ftp:')],
    [{ url: 'data:text/html,<p>hi</p>', depth: 2 }, startsWith('data:')],
    [{ url: 'mailto:editor@example.com', depth: 2 }, startsWith('mailto:')],
    // Missing its start, and what's left looks like a scheme
    [{ url: 'localhost:3000/story', depth: 2 }, startsWith('localhost:')]
  ])
})

test('url can\'t carry a username or password', () => {
  const error = refused('"url" can\'t contain a username or password')
  checkAll([
    [{ url: 'https://user:secret@example.com/story', depth: 2 }, error],
    [{ url: 'https://user@example.com/story', depth: 2 }, error],
    [{ url: 'https://:secret@example.com/story', depth: 2 }, error]
  ])
})

test('depth must be the number 1 or 2', () => {
  const url = 'https://example.com/a'
  checkAll([
    [{ url }, refused('"depth" is missing: send 1 or 2, how many links away from the article to go')],
    ...[0, 3, -1, 1.5, '2', '1', true, null, [2], { value: 2 }].map(depth =>
      [{ url, depth }, refused(`"depth" must be the number 1 or 2 (got ${JSON.stringify(depth)})`)])
  ])
})

test('fields other than url and depth are refused, not ignored', () => {
  const url = 'https://example.com/a'
  checkAll([
    [{ url, depth: 2, maxPages: 1000 }, refused('"maxPages" can\'t be set: only "url" and "depth" can')],
    [{ url, depth: 2, timeLimitMs: 1, maxPages: 1 }, refused('"timeLimitMs", "maxPages" can\'t be set: only "url" and "depth" can')],
    // A misspelled field shows up as missing first, since the real one isn't there
    [{ url, dept: 2 }, refused('"depth" is missing: send 1 or 2, how many links away from the article to go')],
    // JSON.parse makes "__proto__" an ordinary field, so it's refused like any other
    [JSON.parse('{"url": "https://example.com/a", "depth": 2, "__proto__": {"depth": 1}}'), refused('"__proto__" can\'t be set: only "url" and "depth" can')]
  ])
})

test('problems are reported one at a time, in the same order: body, url, depth, other fields', () => {
  checkAll([
    [{ url: 42, depth: 9, extra: true }, refused('"url" must be text, like "https://..."')],
    [{ url: 'https://example.com/a', depth: 9, extra: true }, refused('"depth" must be the number 1 or 2 (got 9)')]
  ])
})

test('the limits can\'t be changed by accident', () => {
  assert.ok(Object.isFrozen(REQUEST_LIMITS))
  assert.ok(Object.isFrozen(REQUEST_LIMITS.depths))
  assert.deepEqual(REQUEST_LIMITS, { maxUrlLength: 2048, depths: [1, 2] })
})

test('readInvestigationId reads plain positive whole numbers', () => {
  for (const [text, expected] of [['1', 1], ['7', 7], ['42', 42], ['9007199254740991', Number.MAX_SAFE_INTEGER]]) {
    assert.equal(readInvestigationId(text), expected, text)
  }
})

test('readInvestigationId gives null for anything that can\'t be an id, so each investigation has one address', () => {
  for (const text of ['0', '-1', '01', '007', '1.0', '1e3', '0x10', ' 7', '7 ', '+7', 'seven', '', '7abc',
    '9007199254740992', '123456789012345678901234567890', undefined, null]) {
    assert.equal(readInvestigationId(text), null, JSON.stringify(text))
  }
})
