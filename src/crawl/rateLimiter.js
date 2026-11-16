import { setTimeout as realSleep } from 'node:timers/promises'

/*************************************************************
Rate limiting
A crawler can send requests far faster than a person clicking links,
so it has to slow itself down for each site it visits. ClaimTrace
waits at least 1 second between two requests to the same host, or
longer if the site's robots.txt asks for it with a Crawl-delay.
Different hosts don't wait for each other.
*************************************************************/

export const RATE_LIMITS = Object.freeze({
  minDelayMs: 1000 // the least time between two requests to one host
})

/*************************************************************
createRateLimiter({ minDelayMs, now, sleep })
Functionality: Remembers when the last request to each host finished,
  and makes the next request to that host wait until enough time has
  passed since then.

  The gap is measured from when a request FINISHED, not when it
  started: a site that took 8 s to answer still gets its full second
  of rest afterwards.

  Hosts are compared by hostname, so www.example.com and example.com
  wait separately (they can be different servers), while http and
  https on the same host share one wait.

  Used in two halves around each request:
    await rateLimiter.wait(url, { crawlDelay })   before it
    rateLimiter.record(url)                       after a real request

IN:  minDelayMs - least wait in milliseconds (default 1000; 0 = never wait)
     now        - clock in milliseconds (default performance.now; tests pass a fake)
     sleep      - async function (ms) that waits that long (tests pass a fake)
OUT: { wait, record }
*************************************************************/
export function createRateLimiter ({
  minDelayMs = RATE_LIMITS.minDelayMs,
  now = () => performance.now(),
  sleep = realSleep
} = {}) {
  const lastFinished = new Map() // hostname -> time the last request to it finished

  /*************************************************************
  wait(url, { crawlDelay, onWait })
  Waits until url's host may be asked again: minDelayMs, or the site's
  Crawl-delay if that's longer, after its last recorded request.
  A host never asked before doesn't wait.

  IN:  crawlDelay - seconds from robots.txt, null if none
       onWait     - called with { url, host, ms, crawlDelay } just
                    before a wait (not called when there's no wait)
  OUT: milliseconds waited (0 if none)
  *************************************************************/
  async function wait (url, { crawlDelay = null, onWait = () => {} } = {}) {
    const host = hostOf(url)
    if (host === null || !lastFinished.has(host)) return 0

    const delayMs = Math.max(minDelayMs, (crawlDelay ?? 0) * 1000)
    const ms = lastFinished.get(host) + delayMs - now()
    if (ms <= 0) return 0

    onWait({ url, host, ms, crawlDelay })
    await sleep(ms)
    return ms
  }

  // A request to url's host just finished (successful or not: a failed request still reached the site)
  function record (url) {
    const host = hostOf(url)
    if (host !== null) lastFinished.set(host, now())
  }

  return { wait, record }
}

// "https://www.example.com/a?b" -> "www.example.com", null if it isn't a url
function hostOf (url) {
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}
