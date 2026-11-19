import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { readServerConfig, SERVER_DEFAULTS } from '../../src/server/serverConfig.js'
import { DEFAULT_DATABASE_PATH } from '../../src/db/database.js'

test('with nothing set, the server listens on 127.0.0.1:3000 and uses the usual database and delay', () => {
  assert.deepEqual(SERVER_DEFAULTS, { port: 3000, host: '127.0.0.1' })
  assert.deepEqual(readServerConfig({}), {
    ok: true,
    config: { port: 3000, host: '127.0.0.1', dbPath: DEFAULT_DATABASE_PATH, minDelayMs: 1000 }
  })
  assert.deepEqual(readServerConfig({ PORT: '', HOST: '  ', CLAIMTRACE_MIN_DELAY_MS: '' }), readServerConfig({}), 'empty counts as not set')
})

test('every setting can be changed with its environment variable', () => {
  const dbPath = path.join('/tmp', 'other.db')
  assert.deepEqual(readServerConfig({ PORT: '8080', HOST: '0.0.0.0', CLAIMTRACE_DB: dbPath, CLAIMTRACE_MIN_DELAY_MS: '0' }), {
    ok: true,
    config: { port: 8080, host: '0.0.0.0', dbPath, minDelayMs: 0 }
  })
  assert.equal(readServerConfig({ HOST: ' 0.0.0.0 ' }).config.host, '0.0.0.0', 'spaces around HOST are dropped')
})

test('PORT can be anything from 0 (any free port) to 65535, with spaces around it', () => {
  const rows = [['0', 0], ['1', 1], ['65535', 65535], [' 3001 ', 3001]]
  for (const [text, port] of rows) {
    assert.equal(readServerConfig({ PORT: text }).config.port, port, `PORT=${JSON.stringify(text)}`)
  }
})

test('a PORT or delay that isn\'t a usable whole number is refused with a sentence naming it', () => {
  const portError = text => `PORT must be a whole number from 0 to 65535, got "${text}"`
  const delayError = text => `CLAIMTRACE_MIN_DELAY_MS must be a whole number 0 or more, got "${text}"`
  const rows = [
    [{ PORT: 'abc' }, portError('abc')],
    [{ PORT: '65536' }, portError('65536')],
    [{ PORT: '-1' }, portError('-1')],
    [{ PORT: '30.5' }, portError('30.5')],
    [{ PORT: '3e3' }, portError('3e3')],
    [{ CLAIMTRACE_MIN_DELAY_MS: 'fast' }, delayError('fast')],
    [{ CLAIMTRACE_MIN_DELAY_MS: '-5' }, delayError('-5')]
  ]
  for (const [env, error] of rows) {
    assert.deepEqual(readServerConfig(env), { ok: false, error }, JSON.stringify(env))
  }
  assert.equal(readServerConfig({ CLAIMTRACE_MIN_DELAY_MS: '100000' }).config.minDelayMs, 100000, 'the delay has no top')
})
