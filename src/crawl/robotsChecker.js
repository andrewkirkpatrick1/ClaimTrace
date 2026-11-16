import { fetchText } from '../fetch/httpClient.js'
import { BOT_NAME } from '../fetch/userAgent.js'
import { parseRobotsTxt, rulesFor, isAllowed } from './robots.js'

// robots.txt gets the same 10 s as a page. 500 KiB is the least the
// standard says a crawler should read; a real file is rarely over 50 KiB.
export const ROBOTS_LIMITS = Object.freeze({
  timeoutMs: 10_000,
  maxBytes: 500 * 1024
})

// The longest Crawl-delay ClaimTrace will wait between requests. One site
// asking for 30 s would use up most of the ~1 minute a whole crawl should
// take, so a site asking for more is skipped instead (see rateLimiter.js).
export const MAX_CRAWL_DELAY_SECONDS = 10

/*************************************************************
fetchRobotsTxt(robotsUrl)
Downloads one robots.txt. Any content type is read: some sites answer
/robots.txt with an html "not found" page and a 200, which simply
parses to no rules.

OUT: fetchText result { statusCode, text, error, ... }
*************************************************************/
export function fetchRobotsTxt (robotsUrl) {
  return fetchText(robotsUrl, { accept: 'text/plain, */*;q=0.5', contentTypes: null, ...ROBOTS_LIMITS })
}

/*************************************************************
createRobotsChecker({ getRobotsTxt, botName })
Functionality: Answers "may ClaimTraceBot fetch this url?" for a whole
  crawl, downloading each site's robots.txt only once.

  robots.txt belongs to one origin (protocol + host + port), so
  http://example.org, https://example.org and https://www.example.org
  each have their own.

  What the robots.txt response means (RFC 9309):
    2xx                 read its rules
    4xx (404, 403...)   there are no rules: everything is allowed
    429, 5xx            the site is overloaded or broken: skip the site
    no response         unreachable or timed out: skip the site
    too large           skip the site
    Crawl-delay > 10 s  skip the site: we can't wait that long

  Skipping is the safe choice: the standard says that when robots.txt
  can't be read, a crawler must assume everything is disallowed.
  429 is a 4xx, but it means "too many requests", so it's treated
  like 5xx: the site is asking crawlers to back off.

IN:  getRobotsTxt - how to download a robots.txt url (default
                    fetchRobotsTxt; tests pass a fake). Returns
                    { statusCode, text, error }.
     botName      - crawler name to look for (default BOT_NAME)
OUT: { check(url) } - an async function returning one of:
     { allowed: true, crawlDelay }   crawlDelay in seconds, null if none
     { allowed: false, reason }      reason is a sentence for page.error
*************************************************************/
export function createRobotsChecker ({ getRobotsTxt = fetchRobotsTxt, botName = BOT_NAME } = {}) {
  // origin -> promise of that site's policy. The promise is stored (not the
  // finished result) so two checks for the same site at the same moment
  // share one download instead of both starting one (Step 6 runs fetches at once).
  const policies = new Map()

  async function check (urlString) {
    let url
    try {
      url = new URL(urlString)
    } catch {
      // Not a url: processPage records it as failed, which says more than "blocked"
      return { allowed: true, crawlDelay: null }
    }

    if (!policies.has(url.origin)) {
      policies.set(url.origin, loadPolicy(`${url.origin}/robots.txt`, getRobotsTxt, botName))
    }
    const policy = await policies.get(url.origin)

    if (policy.skipSite) return { allowed: false, reason: policy.reason }

    const { allowed, rule } = isAllowed(policy.rules, url.pathname + url.search)
    if (allowed) return { allowed: true, crawlDelay: policy.crawlDelay }
    return { allowed: false, reason: `Blocked by robots.txt (Disallow: ${rule.pattern})` }
  }

  return { check }
}

/*************************************************************
loadPolicy(robotsUrl, getRobotsTxt, botName)
Downloads one robots.txt and turns the response into a policy:
  { skipSite: false, rules, crawlDelay }  rules to check urls against
  { skipSite: true, reason }              robots.txt couldn't be read
Never throws: a broken download is a "skip the site" policy.
*************************************************************/
async function loadPolicy (robotsUrl, getRobotsTxt, botName) {
  let response
  try {
    response = await getRobotsTxt(robotsUrl)
  } catch (error) {
    return skipSite(`robots.txt couldn't be read (${error.message})`)
  }

  const { statusCode, text, error } = response

  if (statusCode === 429 || statusCode >= 500) {
    return skipSite(`robots.txt answered ${statusCode}`)
  }
  if (statusCode >= 400) {
    return { skipSite: false, rules: [], crawlDelay: null } // no robots.txt: no rules
  }
  if (error !== null) {
    return skipSite(`robots.txt couldn't be read (${error})`) // network error, timeout, too large
  }

  const { rules, crawlDelay } = rulesFor(parseRobotsTxt(text ?? ''), botName)
  if (crawlDelay !== null && crawlDelay > MAX_CRAWL_DELAY_SECONDS) {
    return skipSite(`robots.txt asks for ${crawlDelay} s between requests, ClaimTrace waits at most ${MAX_CRAWL_DELAY_SECONDS} s`)
  }
  return { skipSite: false, rules, crawlDelay }
}

function skipSite (problem) {
  return { skipSite: true, reason: `Site skipped: ${problem}` }
}
