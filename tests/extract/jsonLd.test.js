import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHtml } from '../../src/extract/parseHtml.js'
import { getJsonLdNodes, hasType } from '../../src/extract/jsonLd.js'

function page (...scripts) {
  return parseHtml(scripts.map(json => `<script type="application/ld+json">${json}</script>`).join(''))
}

test('getJsonLdNodes reads a single object', () => {
  const nodes = getJsonLdNodes(page('{"@type": "NewsArticle", "headline": "A"}'))
  assert.deepEqual(nodes.map(node => node.headline), ['A'])
})

test('getJsonLdNodes flattens arrays and @graph', () => {
  const nodes = getJsonLdNodes(page(
    '[{"@type": "WebSite"}, {"@type": "Organization"}]',
    '{"@graph": [{"@type": "NewsArticle"}, {"@type": "Person"}]}'
  ))
  // the @graph wrapper itself is kept too, followed by its contents
  assert.deepEqual(nodes.map(node => node['@type']), ['WebSite', 'Organization', undefined, 'NewsArticle', 'Person'])
})

test('getJsonLdNodes skips broken JSON and keeps going', () => {
  const nodes = getJsonLdNodes(page('{ broken', '{"@type": "NewsArticle"}'))
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0]['@type'], 'NewsArticle')
})

test('getJsonLdNodes ignores null and non-object entries', () => {
  const nodes = getJsonLdNodes(page('[null, 5, "text", {"@type": "Article"}]'))
  assert.equal(nodes.length, 1)
})

test('getJsonLdNodes returns an empty list when there is no JSON-LD', () => {
  assert.deepEqual(getJsonLdNodes(parseHtml('<p>hi</p>')), [])
})

test('hasType works with a string or an array @type', () => {
  assert.equal(hasType({ '@type': 'NewsArticle' }, ['NewsArticle']), true)
  assert.equal(hasType({ '@type': ['Article', 'NewsArticle'] }, ['NewsArticle']), true)
  assert.equal(hasType({ '@type': 'WebSite' }, ['NewsArticle', 'Article']), false)
  assert.equal(hasType({}, ['Article']), false)
})
