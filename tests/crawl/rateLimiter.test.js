import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRateLimiter, RATE_LIMITS } from '../../src/crawl/rateLimiter.js'

// A clock that only moves when told to, and a sleep that moves it instead of really waiting
function fakeTime () {
  const clock = { time: 0, sleeps: [] }
  clock.now = () => clock.time
  clock.sleep = async ms => {
    clock.sleeps.push(ms)
    clock.time += ms
  }
  clock.advance = ms => { clock.time += ms }
  return clock
}

function limiterWithFakeTime (options = {}) {
  const clock = fakeTime()
  const rateLimiter = createRateLimiter({ now: clock.now, sleep: clock.sleep, ...options })
  return { clock, rateLimiter }
}

test('waits at least 1 second by default', () => {
  assert.equal(RATE_LIMITS.minDelayMs, 1000)
})

test('the first request to a host doesn\'t wait', async () => {
  const { clock, rateLimiter } = limiterWithFakeTime()
  assert.equal(await rateLimiter.wait('https://a.example/1'), 0)
  assert.deepEqual(clock.sleeps, [])
})

test('the next request to the same host waits the rest of the second', async () => {
  const { clock, rateLimiter } = limiterWithFakeTime()

  rateLimiter.record('https://a.example/1')
  clock.advance(300) // e.g. the page took 300 ms to process

  assert.equal(await rateLimiter.wait('https://a.example/2'), 700)
  assert.deepEqual(clock.sleeps, [700])
})

test('no wait once the delay has already passed', async () => {
  const { clock, rateLimiter } = limiterWithFakeTime()

  rateLimiter.record('https://a.example/1')
  clock.advance(1500)

  assert.equal(await rateLimiter.wait('https://a.example/2'), 0)
  assert.deepEqual(clock.sleeps, [])
})

test('the wait counts from when the last request finished', async () => {
  const { clock, rateLimiter } = limiterWithFakeTime()

  await rateLimiter.wait('https://a.example/1')
  clock.advance(8000) //                    a slow answer...
  rateLimiter.record('https://a.example/1') // ...recorded when it finished

  assert.equal(await rateLimiter.wait('https://a.example/2'), 1000) // a full second after it
})

test('different hosts don\'t wait for each other', async () => {
  const { clock, rateLimiter } = limiterWithFakeTime()

  rateLimiter.record('https://a.example/1')
  assert.equal(await rateLimiter.wait('https://b.example/1'), 0)
  assert.equal(await rateLimiter.wait('https://www.a.example/1'), 0) // www is a host of its own
  assert.deepEqual(clock.sleeps, [])
})

test('http and https on the same host share one wait', async () => {
  const { rateLimiter } = limiterWithFakeTime()

  rateLimiter.record('http://a.example/1')
  assert.equal(await rateLimiter.wait('https://a.example/2'), 1000)
})

test('a Crawl-delay longer than a second is used instead', async () => {
  const { rateLimiter } = limiterWithFakeTime()

  rateLimiter.record('https://a.example/1')
  assert.equal(await rateLimiter.wait('https://a.example/2', { crawlDelay: 5 }), 5000)
})

test('a Crawl-delay shorter than a second still waits a second', async () => {
  const { rateLimiter } = limiterWithFakeTime()

  rateLimiter.record('https://a.example/1')
  assert.equal(await rateLimiter.wait('https://a.example/2', { crawlDelay: 0.5 }), 1000)
  rateLimiter.record('https://a.example/2')
  assert.equal(await rateLimiter.wait('https://a.example/3', { crawlDelay: 0 }), 1000)
})

test('onWait is told about each wait before it starts, and not when there is none', async () => {
  const { rateLimiter } = limiterWithFakeTime()
  const waits = []
  const onWait = info => waits.push(info)

  await rateLimiter.wait('https://a.example/1', { onWait }) // first request: no wait
  rateLimiter.record('https://a.example/1')
  await rateLimiter.wait('https://a.example/2', { crawlDelay: 3, onWait })

  assert.deepEqual(waits, [{ url: 'https://a.example/2', host: 'a.example', ms: 3000, crawlDelay: 3 }])
})

test('minDelayMs 0 never waits, unless the site asks for a Crawl-delay', async () => {
  const { rateLimiter } = limiterWithFakeTime({ minDelayMs: 0 })

  rateLimiter.record('https://a.example/1')
  assert.equal(await rateLimiter.wait('https://a.example/2'), 0)
  assert.equal(await rateLimiter.wait('https://a.example/2', { crawlDelay: 2 }), 2000)
})

test('invalid urls never wait and aren\'t recorded', async () => {
  const { rateLimiter } = limiterWithFakeTime()

  rateLimiter.record('not a url')
  assert.equal(await rateLimiter.wait('not a url'), 0)
})

test('without a fake clock it really waits', async () => {
  const rateLimiter = createRateLimiter({ minDelayMs: 50 })

  rateLimiter.record('https://a.example/1')
  const start = performance.now()
  await rateLimiter.wait('https://a.example/2')

  // timers can fire a millisecond or so early
  assert.ok(performance.now() - start >= 45, `waited ${performance.now() - start} ms`)
})
