/*************************************************************
Scope: which links the crawler fetches.
v1 follows news articles and other web pages. Social media, pdfs and
academic papers are out of scope (from the project overview): they
stay in the graph as pages, with the link to them, but aren't fetched.
*************************************************************/

// Sites whose pages are posts, videos or threads, not articles.
// youtu.be and t.co are YouTube's and Twitter's own short links.
const SOCIAL_MEDIA = [
  'x.com', 'twitter.com', 't.co',
  'facebook.com', 'instagram.com', 'reddit.com', 'tiktok.com',
  'youtube.com', 'youtu.be'
]

// Sites that lead to academic papers (usually a pdf or a paywall)
const PAPER_SITES = ['doi.org', 'arxiv.org']

/*************************************************************
shouldFollow(url)
Functionality: Decides from the url alone, without any request,
  whether the crawler should fetch a page.

  - A site matches its own domain and every subdomain of it:
    x.com, www.x.com and mobile.x.com all match x.com,
    but notx.com and x.com.example.org don't.
  - A pdf is a url whose path ends in .pdf (any case, query ignored).
    Pdfs without .pdf in the url are still caught by fetchHtml,
    which turns away anything that isn't html.
  - An invalid url is let through: processPage records it as failed,
    which is the right status for it.

IN:  url string
OUT: { follow: true } or { follow: false, reason }
     reason - why it's out of scope, e.g. 'social media (x.com)'
*************************************************************/
export function shouldFollow (urlString) {
  let url
  try {
    url = new URL(urlString)
  } catch {
    return { follow: true }
  }

  const host = url.hostname.replace(/\.$/, '') // "x.com." is the same host as "x.com"

  const social = SOCIAL_MEDIA.find(domain => isOnSite(host, domain))
  if (social) return { follow: false, reason: `social media (${social})` }

  const paperSite = PAPER_SITES.find(domain => isOnSite(host, domain))
  if (paperSite) return { follow: false, reason: `academic paper (${paperSite})` }

  // pathname leaves out the ?query, so /report.pdf?download=1 is a pdf,
  // but /viewer?file=report.pdf isn't (fetchHtml catches it if it is one)
  if (url.pathname.toLowerCase().endsWith('.pdf')) return { follow: false, reason: 'pdf' }

  return { follow: true }
}

// The host is the domain itself or one of its subdomains. Checking for
// ".x.com" at the end (with the dot) is what keeps notx.com from matching.
function isOnSite (host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}
