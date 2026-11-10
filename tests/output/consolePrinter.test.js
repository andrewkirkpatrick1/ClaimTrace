import { test } from 'node:test'
import assert from 'node:assert/strict'
import { printArticle, printError, printTotals } from '../../src/output/consolePrinter.js'

// Runs fn with console.log captured, returns everything it printed as one string
function captureOutput (t, fn) {
  const log = t.mock.method(console, 'log', () => {})
  fn()
  return log.mock.calls.map(call => call.arguments.join(' ')).join('\n')
}

const summary = { found: 3, kept: 2, skipped: 1, skippedBy: { duplicate: 1 } }
const body = { text: 'x'.repeat(1234), element: {}, method: 'schema' }

const article = {
  url: 'https://www.example.com/news/bridge-vote',
  title: 'City council approves new bridge',
  siteName: 'Example News',
  author: 'Jane Doe',
  date: '2026-09-25T14:00:00.000Z',
  dateSource: 'schema:datePublished',
  body: body.text,
  links: [
    { absoluteUrl: 'https://www.citygov.example/minutes', linkText: 'meeting minutes', contextSentence: 'The vote passed, according to meeting minutes.', isInternal: false },
    { absoluteUrl: 'https://www.example.com/news/report', linkText: 'report', contextSentence: 'A report found the bridge unsafe.', isInternal: true }
  ]
}

test('printArticle shows the header, metadata and summary', t => {
  const output = captureOutput(t, () => printArticle(article, body, summary))

  assert.match(output, /^=+\nhttps:\/\/www\.example\.com\/news\/bridge-vote\n=+/)
  assert.match(output, /Title: +City council approves new bridge/)
  assert.match(output, /Site: +Example News/)
  assert.match(output, /Author: +Jane Doe/)
  assert.match(output, /Published: 2026-09-25T14:00:00\.000Z  \(from schema:datePublished\)/)
  assert.match(output, /Body: +found by schema, 1,234 characters/)
  assert.match(output, /Links: +Kept 2 of 3 links \(skipped 1: 1 duplicate\)/)
})

test('printArticle numbers each link with its type, url and quoted sentence', t => {
  const output = captureOutput(t, () => printArticle(article, body, summary))

  assert.match(output, / {2}1\. meeting minutes {2}\[external\]\n {5}https:\/\/www\.citygov\.example\/minutes\n {5}"The vote passed, according to meeting minutes\."/)
  assert.match(output, / {2}2\. report {2}\[same site\]/)
})

test('missing metadata prints as "unknown"', t => {
  const bare = { ...article, title: null, siteName: null, author: null, date: null, dateSource: null }
  const output = captureOutput(t, () => printArticle(bare, body, summary))

  assert.match(output, /Title: +unknown/)
  assert.match(output, /Site: +unknown/)
  assert.match(output, /Author: +unknown/)
  assert.match(output, /Published: unknown/)
})

test('warns when the body was guessed or its container wasn\'t found', t => {
  const output = captureOutput(t, () => printArticle(article, { ...body, method: 'paragraphs', element: null }, summary))

  assert.match(output, /Warning: page has no schema text/)
  assert.match(output, /Warning: could not find the body element/)
})

test('says so when there are no source links', t => {
  const output = captureOutput(t, () => printArticle({ ...article, links: [] }, body, { ...summary, kept: 0 }))
  assert.match(output, /No source links found in the article body\./)
})

test('long context sentences wrap at 100 characters', t => {
  const long = { ...article.links[0], contextSentence: 'word '.repeat(60).trim() }
  const output = captureOutput(t, () => printArticle({ ...article, links: [long] }, body, summary))

  const sentenceLines = output.split('\n').filter(line => line.includes('word'))
  assert.ok(sentenceLines.length > 1, 'should wrap onto several lines')
  for (const line of sentenceLines) assert.ok(line.length <= 100, `line too long: ${line.length}`)
})

test('printError shows the url and why it was skipped', t => {
  const output = captureOutput(t, () => printError('https://www.example.com/a', 'Response failed: 403 Forbidden'))

  assert.match(output, /https:\/\/www\.example\.com\/a/)
  assert.match(output, /Skipped: Response failed: 403 Forbidden/)
})

test('printTotals counts articles processed and links found, ignoring failures', t => {
  const output = captureOutput(t, () => printTotals([article, null, { ...article, links: [article.links[0]] }]))
  assert.match(output, /Done: 2 of 3 articles processed, 3 source links found/)
})
