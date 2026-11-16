/*************************************************************
robots.txt: parsing and matching
A site's /robots.txt says which parts of it crawlers may visit.
This file only turns its text into decisions; it makes no requests
(fetching and remembering robots.txt is robotsChecker.js's job).

The rules follow RFC 9309, the robots.txt standard:

  User-agent: ClaimTraceBot     <- a group starts with one or more
  User-agent: OtherBot             User-agent lines...
  Disallow: /private/           <- ...followed by its rules
  Allow: /private/press/
  Crawl-delay: 5                <- not in the standard, but widely used

  User-agent: *                 <- the group for every other crawler
  Disallow: /search
*************************************************************/

/*************************************************************
parseRobotsTxt(text)
Functionality: Reads a robots.txt file into its groups.
  - Keys are case insensitive (Disallow, disallow, DISALLOW).
  - "#" starts a comment, to the end of the line.
  - User-agent lines in a row share one group. A User-agent line
    after a rule starts a new group.
  - Rules before the first User-agent line belong to no group and
    are ignored.
  - An empty "Disallow:" blocks nothing, so it isn't kept.
  - Lines it doesn't know (Sitemap, Host, typos) are ignored.

IN:  text of a robots.txt file
OUT: [{ agents, rules, crawlDelay }]
     agents     - lower-case crawler names ('claimtracebot', '*')
     rules      - [{ allow, pattern }] in file order, allow is true/false
     crawlDelay - seconds to wait between requests, null if not given
*************************************************************/
export function parseRobotsTxt (text) {
  const groups = []
  let group = null
  let lastLineWasAgent = false

  // A byte order mark can sit before the first line; \r\n, \r and \n all end a line
  for (const rawLine of text.replace(/^﻿/, '').split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*/, '').trim()
    const colon = line.indexOf(':')
    if (colon === -1) continue

    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()

    if (key === 'user-agent') {
      // Agent lines in a row build up the same group
      if (!lastLineWasAgent) {
        group = { agents: [], rules: [], crawlDelay: null }
        groups.push(group)
      }
      group.agents.push(agentName(value))
      lastLineWasAgent = true
    } else if (key === 'allow' || key === 'disallow') {
      lastLineWasAgent = false
      if (group && value !== '') group.rules.push({ allow: key === 'allow', pattern: value })
    } else if (key === 'crawl-delay') {
      lastLineWasAgent = false
      const seconds = Number(value)
      if (group && value !== '' && Number.isFinite(seconds) && seconds >= 0) group.crawlDelay = seconds
    }
  }

  return groups
}

// "ClaimTraceBot/1.0" -> "claimtracebot". The standard says to match only the
// name (the "product token"), ignoring case; some files add a version anyway.
function agentName (value) {
  return value.split('/')[0].trim().toLowerCase()
}

/*************************************************************
rulesFor(groups, botName)
Functionality: Picks the rules that apply to one crawler.
  1. Every group naming the crawler (any case), combined.
  2. Only if there is none: every "*" group, combined.
  3. If there's neither, no rules: everything is allowed.

  The two are never mixed. A site that has a ClaimTraceBot group
  has written rules just for us, and the "*" rules don't apply.

IN:  groups from parseRobotsTxt, crawler name (BOT_NAME)
OUT: { rules, crawlDelay }
     crawlDelay - the longest one among the groups used, null if none
*************************************************************/
export function rulesFor (groups, botName) {
  const name = botName.toLowerCase()
  let matching = groups.filter(group => group.agents.includes(name))
  if (matching.length === 0) matching = groups.filter(group => group.agents.includes('*'))

  const delays = matching.map(group => group.crawlDelay).filter(delay => delay !== null)
  return {
    rules: matching.flatMap(group => group.rules),
    crawlDelay: delays.length > 0 ? Math.max(...delays) : null
  }
}

/*************************************************************
isAllowed(rules, path)
Functionality: Decides whether a crawler may fetch one path.
  - The rule with the longest matching pattern wins, wherever it is
    in the file: "Allow: /private/press/" beats "Disallow: /private/".
  - If an Allow and a Disallow match with the same length, Allow wins.
  - No matching rule means allowed.
  - /robots.txt itself is always allowed.

  In patterns, "*" matches any characters, and "$" at the end means
  the path must end there ("Disallow: /*.json$").

IN:  rules from rulesFor, path with its query ("/search?q=x"),
     as in url.pathname + url.search
OUT: { allowed, rule }
     rule - the rule that decided ({ allow, pattern }), null if none matched
*************************************************************/
export function isAllowed (rules, path) {
  if (path === '/robots.txt') return { allowed: true, rule: null }

  let best = null
  for (const rule of rules) {
    if (!matches(rule.pattern, path)) continue

    const longer = best === null || rule.pattern.length > best.pattern.length
    const sameLengthAllow = best !== null && rule.pattern.length === best.pattern.length && rule.allow
    if (longer || sameLengthAllow) best = rule
  }

  return { allowed: best === null || best.allow, rule: best }
}

/*************************************************************
matches(pattern, path)
Turns a pattern into a regular expression that matches from the
start of the path:
  /news        -> ^/news        (anything starting with /news)
  /*.pdf$      -> ^/.*\.pdf$    (ending in .pdf)
Everything except * and a final $ is matched literally, so a "." or
"?" in a pattern means just that character.
*************************************************************/
function matches (pattern, path) {
  const anchored = pattern.endsWith('$')
  const body = anchored ? pattern.slice(0, -1) : pattern
  const regex = '^' + body.split('*').map(escapeRegex).join('.*') + (anchored ? '$' : '')
  return new RegExp(regex).test(path)
}

// Puts a \ before every character that means something in a regular expression
function escapeRegex (text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
