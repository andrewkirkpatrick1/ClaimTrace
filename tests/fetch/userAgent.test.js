import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { BOT_NAME, USER_AGENT } from '../../src/fetch/userAgent.js'

const packageJson = createRequire(import.meta.url)('../../package.json')

test('the bot is called ClaimTraceBot', () => {
  assert.equal(BOT_NAME, 'ClaimTraceBot')
})

test('User-Agent is ClaimTraceBot/<package.json version>, plus the homepage when one is set', () => {
  const expected = `ClaimTraceBot/${packageJson.version}`
  const withHomepage = `${expected} (+${packageJson.homepage})`

  assert.equal(USER_AGENT, packageJson.homepage ? withHomepage : expected)
})

test('User-Agent does not pretend to be a browser', () => {
  assert.doesNotMatch(USER_AGENT, /Mozilla|Chrome|Safari/)
})
