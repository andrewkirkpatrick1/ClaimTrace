import { createRequire } from 'module'

/*************************************************************
CRAWLER IDENTITY
Every request ClaimTrace makes says who it is, instead of pretending
to be a browser, so site owners can see what's visiting and find out
more about it. robots.txt rules (Milestone 3) are matched against
BOT_NAME.

  User-Agent: ClaimTraceBot/0.6.0 (+https://github.com/andrewkirkpatrick1/ClaimTrace)

The version comes from package.json, and the link from package.json's
"homepage" field. Until "homepage" is set, the link is left out.

Some sites block requests that don't come from a browser. Those pages
fail with a 403 and are reported as failed, which is the honest
result: the site has said it doesn't want to be crawled.
*************************************************************/

export const BOT_NAME = 'ClaimTraceBot'

const packageJson = createRequire(import.meta.url)('../../package.json')

export const USER_AGENT = buildUserAgent(packageJson.version, packageJson.homepage)

// "ClaimTraceBot/0.2.0 (+https://...)" or "ClaimTraceBot/0.2.0" when there's no homepage
function buildUserAgent (version, homepage) {
  const name = `${BOT_NAME}/${version}`
  return homepage ? `${name} (+${homepage})` : name
}
