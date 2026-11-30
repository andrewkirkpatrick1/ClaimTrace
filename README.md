# ClaimTrace

ClaimTrace follows the links an article cites to show where its claims come from.

Give it a news article, and it finds the pages that article links to as sources, then the pages *those* link to, and lays the trail out by publication date. Every connection is a real hyperlink on the page, not a guess.

> **Status: Milestones 1–8 of 10 done.** ClaimTrace runs as a web page (`npm run serve`): paste an article's address, pick how far to follow its links, watch the crawl's progress, and explore the trail as an interactive graph. Click a page for its date and where that came from, its links in and out, and its Wayback Machine history; click an arrow for the sentence it was in; the page with the oldest date is marked "earliest found" (never "origin"). Each investigation is saved and has its own address, which reopens it without crawling again. Underneath is a command-line tool that reads an article, lists its source links, and crawls those links up to two levels deep, keeping every page it finds (including the ones it couldn't or wouldn't fetch), with results saved as JSON or in a SQLite database (see [Roadmap](#roadmap)).

![The ClaimTrace page: the form to start an investigation, and under it the made-up example drawn as a graph, with the start article on the right, its sources further left by date, the oldest marked "earliest found", pages with no date in a row underneath, and the details panel beside the graph showing that oldest page: its date and where it came from, what "earliest found" does and doesn't mean, its Wayback Machine link and the page that links to it](docs/images/graph-page.png)

*The page, with the form at the top and the made-up example (`/?demo`) drawn below it. Older pages are further left; pages with no date sit in their own row; hollow pages couldn't be used. A real investigation is drawn the same way.*

## What it does today

For each article URL, ClaimTrace:

1. Downloads the page
2. Reads its title, site, author and publication date, and records where the date came from
3. Finds the article body, including on live blogs
4. Lists the links inside the body, each with its link text and the sentence around it
5. Skips everything that isn't a source (menus, share buttons, "get the app" links, topic pages, links back to the same page, duplicates) and reports how many links it skipped and why

Example output:

```
====================================================================================================
https://www.nbcnews.com/weather/hurricanes/live-blog/live-updates-isaias-continues-path-inland-...
====================================================================================================
Title:     At least 4 dead as Isaias moves inland
Site:      NBC News
Author:    NBC News
Published: 2026-10-10T09:41:27.747Z  (from schema:datePublished)
Body:      found by schema, 27,997 characters
Links:     Kept 8 of 9 links (skipped 1: 1 duplicate)

  3. NBC South Florida  [external]
     https://www.nbcmiami.com/news/local/crying-and-carrying-on-stepson-speaks-after-woman-...
     "Family said the woman died as she was lying next to the father at the location, NBC South
     Florida reported."
```

With `--depth 2`, ClaimTrace also **crawls**: it reads every source the article links to, then every source *those* pages link to, and reports all of them with how they connect. While crawling it:

- keeps every page it found, including ones that failed, timed out or weren't web pages, so gaps in the trail stay visible
- doesn't fetch social media, PDFs or paper sites, but keeps them as pages with the link to them ([Scope](#scope))
- follows each site's robots.txt ([robots.txt](#robotstxt)) and waits at least a second between requests to the same site ([Rate limiting](#rate-limiting))
- stops at 25 pages or 90 seconds, and says how many pages it found but didn't visit ([Speed](#speed))
- can save the whole result as JSON with `--json` ([JSON output](#json-output))
- can save it in a database with `--save`, then list saved crawls with `--list` and print one again with `--show <id>`, with no crawling ([Database](#database))

The same crawls can be started over HTTP: `npm run serve` starts a web API that takes a url, crawls it in the background, and answers with the result as JSON ([API](#api), [Running the server](#running-the-server)).

The same server sends **the page** at http://127.0.0.1:3000. Paste an article's address, pick 1 or 2 steps, and press Trace it: the page shows the crawl's progress ("Fetched 8 of 19 pages found so far · 14 s"), then draws the trail ([Following an investigation](#following-an-investigation)). The graph has older pages further left, pages with no date in a row of their own, and greyed-out pages for the ones that couldn't be used. It can be zoomed and dragged, and pages can be labeled by site or by title. Clicking a page or an arrow opens its details in a panel beside the graph: a page's date and where it came from, its links in and out (each one selectable, so every arrow can be reached from the keyboard) and a link to its Wayback Machine history; an arrow's link text, marked in the sentence it was in. The page with the oldest date is marked "earliest found", and the page says what that does and doesn't mean ([Laying out the graph](#laying-out-the-graph), [Zooming and selecting](#zooming-and-selecting)). Each investigation has its own address (`/?investigation=7`) that reopens it without crawling, and `/?demo` draws a made-up example ([The graph page's data](#the-graph-pages-data)).

## Getting started

Requires [Node.js](https://nodejs.org) 22.13 or newer (for its built-in SQLite).

```bash
npm install

# One or more articles
npm start -- https://www.example.com/news/some-article

# Urls from a file (one per line, # for comments)
npm start -- --file examples/articles.txt

# The sample articles used while building Milestone 2, using the dev cache
npm run demo

# Crawl: follow source links 2 levels deep, up to 25 pages
npm run crawl -- https://www.example.com/news/some-article
npm start -- --depth 1 --max-pages 10 https://www.example.com/news/some-article

# Crawl and also save the result as JSON (one url; replaces the file if it's there)
npm run crawl -- --json crawl.json 'https://www.example.com/news/some-article'

# Crawl and save it in the database, then list and show saved investigations
npm run crawl -- --save 'https://www.example.com/news/some-article'
npm start -- --list
npm start -- --show 1
npm start -- --show 1 --json crawl-1.json

# Start the web API on http://127.0.0.1:3000 (Ctrl+C stops it)
npm run serve
PORT=8080 npm run serve
```

> Crawls wait at least 1 second between requests to the same site (see [Rate limiting](#rate-limiting)), so a crawl of many pages on one site takes a little while. Use `--cache` when re-running: pages from the cache aren't requested, so they don't wait.

### Dev cache

Re-running the same articles while developing doesn't need to download them every time. With `--cache`, pages are saved to `.cache/html/` (git-ignored) and reused on later runs.

```bash
npm start -- --cache https://www.example.com/news/some-article
npm run cache:clear   # empty the cache
```

The cache is a development convenience only. It's off by default and lives in one module (`src/fetch/htmlCache.js`), so it can be removed without touching the rest of the pipeline.

## Tests

```bash
npm test                 # run all tests
npm run test:coverage    # with a coverage report
```

Tests use Node's built-in test runner (`node:test`), so there's nothing extra to install, and they never touch the internet:

- **Extraction** (`tests/extract/`) runs against small hand-written pages in `tests/fixtures/`, modeled on real ones: a regular article with every kind of link that should be skipped, a live blog, a page with no schema, and a page with no article. Real news pages aren't stored in the repo.
- **Fetching** (`tests/fetch/`) runs against a local web server started by the tests: redirects, 403/404/500 responses, unreachable sites, the User-Agent header and the cache.
- **The database** (`tests/db/`) uses temporary database files and in-memory databases, and checks every rule the tables enforce.
- **The CLI** (`tests/cli.test.js`) runs the real command end to end, including `--file`, `--cache`, crawls, `--json`, and saving and showing investigations (a crawl saved in one run is shown by the next).
- **The server** (`tests/server/`) answers real HTTP requests on a free port, with crawls held part way by a fake `getHtml` so tests can look at them running. The page's files are tested against a temp `public/` folder with a secret file beside it that no request may reach.
- **The page** (`tests/public/`): the graph model (including which page is earliest found, and the tag's room in the layout), the details panel's contents (a page's links, the Wayback address, the link's words in its sentence) and the page's address, API client, polling and message modules, imported straight from `public/` (the API client against a fake `fetch`, and once against the real API server), and a check that the made-up investigation has the real models' fields and could have come from a real crawl. The parts only a browser can run (`app.js`, the drawing) are checked in a browser. `tests/serve.test.js` runs `npm run serve`'s program in a child process, to check what only the whole program does: its settings, the startup sweep, and stopping on Ctrl+C or SIGTERM.

The cache and database tests use a temporary folder (via `CLAIMTRACE_CACHE_DIR` and `CLAIMTRACE_DB`), so your own `.cache/` and `data/` are never changed.

## Design decisions

The project plan left these choices open. For each one: what was picked, what else was considered, why, and what would change the decision. The sections linked go into detail.

**JavaScript (Node) for the backend** (Milestone 1), rather than Python. The graph page will be JavaScript whatever the backend is, so a Node backend means one language across the whole project. Learning Node and server-side JavaScript was also one of the goals. And Node had what the crawler needed: `fetch` is built in, and [cheerio](https://cheerio.js.org) reads HTML with the same CSS selectors a browser uses, which covers what Python's requests and BeautifulSoup would have given. Since then, Node's built-in `node:sqlite`, `node:http` and `node:test` have kept the project to one dependency, cheerio.

**Which links count as sources** (Milestone 2): only links inside paragraphs (`p a[href]`) within the article body, where the body is found from the page's own schema.org `articleBody` text, and every skipped link has one of seven named reasons ([How it works](#how-it-works)). The other options were every link on the page, which brings in menus, related stories and share buttons, or a readability library that guesses the main content. The paragraph rule is simple enough to explain and test on hand-written pages, and the skip counts show what was left out. What it misses: links in lists, tables or captions, and pages that build their content with JavaScript (see [Known limitations](#known-limitations)).

**Breadth-first, one page at a time, with fixed limits** (Milestone 3): depth 2, 25 pages, 90 s, robots.txt respected, 1 s between requests to the same site, and an honest User-Agent ([Crawling](#crawling)). Breadth-first means that when the cap cuts a crawl short, the deepest pages are the ones left out. Fetching several pages at once was measured and decided against: most of a crawl is waiting between requests to the same one or two sites, which running pages side by side can't shorten, and the page order would change from run to run ([Speed](#speed)).

**SQLite through `node:sqlite`** (Milestone 4), rather than Postgres. One file, no database server to run, and no dependency. Visitors only reach the data through the server, so one server with one file on its disk serves everyone. Several servers, or a host with no disk that lasts, would need Postgres; all database code is in `src/db/`, with async functions and plain SQL, so that change would stay there ([Why SQLite](#database)).

**Crawls run in the background; the page polls for them** (Milestone 5). Starting an investigation saves it and answers `202 Accepted` with its address at once, and the page asks every second or so how it's going ([API](#api)). Crawling inside the request would keep it open for up to 90 s, longer than many hosts and proxies allow. A job queue service (Redis with BullMQ, for example) would be a second program to run and a dependency, for very little traffic. Streaming progress (Server-Sent Events or WebSockets) would update faster, but polling plain GET requests is simpler and works on any host.

**One crawl at a time, with at most 5 waiting** (Milestone 5). The rate limiter isn't safe for two crawls at once: both could finish waiting at the same moment and ask the same site together. One at a time, sharing one rate limiter, keeps every site's second between requests. The 6th waiting crawl is turned away (`503`). If the line gets long, the next step is a per-site lock in the rate limiter, so 2–3 crawls could run side by side ([Background crawls](#background-crawls)).

**`node:http` with a small router of our own, not Express** (Milestone 5). Three endpoints don't need a framework, there's no dependency to add, and every step of a request (routing, reading the body, size and type checks, error answers) is code in the project that can be followed and tested. Express 5 would have been the choice for a bigger API, or one with logins and sessions.

**Progress only in memory; unfinished crawls aren't run again** (Milestone 5). How far the running crawl has got lives in the server's memory, and its pages are saved once, when it finishes, so the tables didn't change. The crawl itself only exists inside that server, so a restart loses it either way. When the server starts, investigations still marked `queued` or `running` are marked `interrupted` rather than started again: rerunning them would be surprising, and a page that crashed the server would crash it again on every restart ([Running the server](#running-the-server)).

**Visitors set only the url and the depth; the server listens on `127.0.0.1` by default** (Milestone 5). The page cap and time limit are the same for everyone, so no request can ask for a huge crawl. Listening only on this computer's own address keeps the server private on a laptop, because it doesn't yet refuse urls that lead to private networks (see [Known limitations](#known-limitations)); a host sets `HOST=0.0.0.0`.

**Plain JavaScript for the page, with no build step** (Milestone 6), rather than a framework like React. It's one page with very little to keep track of (what's selected, and the zoom), and the browser runs its files exactly as they're written, as ES modules. Nothing has to be compiled before it runs, and every line can be followed in the browser's developer tools. React would have brought a build tool (Vite, say), JSX and its own way of handling state, all to learn on top of the graph itself. Milestone 8's side panel was the point to look again, and plain JavaScript still held: the state is what's selected, how it was selected, and the label choice, each changed in one function ([The page's files](#the-pages-files)).

**D3 for the graph** (Milestone 6), after comparing it with Cytoscape.js and vis-network. The deciding requirement was laying pages out by date, older further along the trail. With D3 that's one rule: each page's x is fixed at its date, and d3-force only decides up and down. Cytoscape.js and vis-network have zoom, click and arrows built in, but their force layouts can't tie a page's position to its date without writing our own layout or adding an extension. D3 is also the smallest download of the three (92 KB gzipped, against 139 KB for Cytoscape.js and 156 KB for vis-network, measured from npm in November 2026), and the milestone's aim was to learn how a force-directed layout works, which D3 makes you set up yourself. The cost is more code of our own: the drawing, zooming and clicking are written out in `public/graph/`. It's installed from npm and sent by our own server, not loaded from a CDN, so the version is locked in `package-lock.json` and visitors' browsers contact nobody else ([Laying out the graph](#laying-out-the-graph)).

**A logarithmic time scale** (Milestone 6), rather than a plain timeline. Sources are usually days old, with a few from years back. On a plain timeline, one 2019 page in the made-up investigation stretches the axis over 7 years, and its four pages from 30 Sep to 12 Oct 2026 land within 4 pixels of each other out of 1000. On a scale of the logarithm of the time before the newest page, a day, a week and a year each get room. The axis is labeled with real dates and the legend says the further back, the more squeezed the time, so nobody reads distances as proportional. Equal spacing in date order was the other option: easy to read, but the gaps would say nothing about how much time passed.

**The page polls, backing off when the server is in trouble** (Milestone 7). While a crawl runs, the page asks for it once a second, setting up each question with `setTimeout` only once the last answer is back, so questions never pile up behind a slow answer (`setInterval` would keep sending them). A server that doesn't answer is asked again after 2, 4, 8 and 16 s, then the page stops and offers Try again: a restarting server isn't hit every second by every open page. A hidden tab asks nothing until it's shown again. The decisions are a pure function (`nextPoll`) tested on its own, and the page only carries them out ([Following an investigation](#following-an-investigation)). The server leaves these successful polls out of its log, which they'd otherwise fill.

**Each investigation's address is `/?investigation=7`** (Milestone 7), rather than `/investigations/7`. The server already sends the page for `/` whatever the query string says, so this needed no new route; a path of its own would need the server to send `index.html` for every `/investigations/<id>`. The page moves there with `history.pushState`, so Back works and nothing reloads.

**Drawn once, when the crawl is done** (Milestone 7), rather than growing as pages arrive. A crawl's pages are only saved when it finishes, so there's nothing to draw before then, and a graph that rearranges itself every second would be hard to follow. Until then the page shows a progress line.

**"Earliest found" is the oldest day, every page on it marked, and never called the origin** (Milestone 8). Pages are compared by their date's day (UTC), not to the second: dates are shown as days, and many pages only give a day (stored as midnight), so comparing times would let a midnight beat a page from the same day for a reason nobody can see. On a tie every page on that day is marked, since picking one would be arbitrary. The words say only what's known: the oldest date among the pages this trail reached, going by each page's own date; an older page may exist that none of these link to, and the pages with no date (counted in the panel) could be older. The other options were marking the single oldest timestamp, or leaving undated pages out of the explanation; both would claim more than ClaimTrace knows ([Laying out the graph](#laying-out-the-graph)).

**Keyboard focus follows how something was selected** (Milestone 8). A click in the graph leaves focus where it is, so a mouse user isn't pulled away from the graph; Enter on a page or a button in the panel moves focus to the panel's heading, which a screen reader then reads; Escape or × puts it back on the page in the graph. The simpler options both fail someone: always moving focus jumps a mouse user's page about, and never moving it leaves a keyboard user stranded when the panel button they pressed is replaced. The panel's buttons share one click listener on the panel (event delegation), so a panel redrawn on every selection never has to wire its buttons up again ([Zooming and selecting](#zooming-and-selecting)).

**The panel sits beside the graph only from 1200 px wide** (Milestone 8), below it on narrower screens. The planned 900 px turned out too narrow in the browser: the drawing scales with its width, labels included, and next to a 340 px panel in a 1024 px window the graph's 11 px labels came out about 7 px. A panel that slides over the graph was the other option; it would hide part of the graph while reading about it.

**Labels can be switched between site and title** (Milestone 8), rather than changing them to titles for good. A real CNN crawl had seven pages all labeled "Energy.gov", but titles cut to 22 characters often look alike too ("Old Mill Bridge close…", "Old Mill Bridge: 2026…"), and sites show at a glance where the trail goes. A switch keeps both, and since a label is cut to the same length either way, switching moves nothing.

**Still to decide:** where to host it (Milestone 10). The host has to allow outbound requests and background work, and keep a disk across restarts for SQLite.

## How it works

```mermaid
flowchart LR
    A[Article URL] --> P
    subgraph P[processPage]
        B[fetch<br/>httpClient / htmlCache] --> C[parseHtml]
        C --> D[extractMetadata<br/>title, site, author, date]
        C --> E[findBody<br/>article text + container]
        E --> F[findSources<br/>content links + context]
    end
    P --> R["Page + Links<br/>(models/)"]
    R --> G[consolePrinter]
```

`processPage` turns one url into a **Page** (with a `fetchStatus`, see [When a page can't be used](#when-a-page-cant-be-used)) and its **Links**. It only returns data and never throws, so the crawler and later the API can share it.

A crawl (`src/crawl/crawler.js`) runs `processPage` on one page at a time, taking urls from a queue:

```mermaid
flowchart LR
    Q[queue<br/>start url, depth 0] --> R{robots.txt<br/>allows it?}
    R -- no --> B[blockedByRobots page]
    R -- yes --> W[wait for the site's turn<br/>rateLimiter] --> P[processPage]
    P --> L[links found]
    L --> S{in scope?}
    S -- no --> O[outOfScope page]
    S -- "yes, new url" --> Q
    P --> D["Investigation + Pages + Links"]
    B --> D
    O --> D
    D --> C[consolePrinter / jsonWriter]
```

Detailed diagrams: [module structure](docs/diagrams/class-diagram.svg) · [processing one url](docs/diagrams/sequence-diagram.svg) · [crawling from one article](docs/diagrams/crawl-sequence-diagram.svg) · [an investigation through the API](docs/diagrams/api-sequence-diagram.svg) · [database tables](docs/diagrams/database.svg) (Mermaid sources are next to them in `docs/diagrams/`).

**Finding the article body** (`src/extract/findBody.js`)

1. Most news sites describe the article in [schema.org](https://schema.org) JSON-LD, including the full text (`articleBody`). Live blogs keep each post's text in `liveBlogUpdate`, so those are collected too.
2. The paragraphs on the page that match that text show where the article is. The body container is the deepest element holding at least 80% of them. That's a single body `div` on a normal article, or the wrapper around all posts on a live blog.
3. Pages with no schema text fall back to the page's long paragraphs that aren't in menus, footers or sidebars and aren't mostly links.

**Picking source links** (`src/extract/findSources.js`)

Only links inside paragraphs (`p a[href]`) within the body container are considered. Each one is turned into a full URL, cleaned of `#fragments` and `utm_` tracking parameters, and skipped if it:

| Reason | Example |
|---|---|
| `noText` | an icon or image link |
| `promo` | ALL-CAPS "CLICK HERE TO GET THE APP" |
| `excludedArea` | inside a nav, footer, share bar or related-stories box |
| `notWebPage` | `mailto:`, `javascript:`, `tel:` |
| `samePage` | a link back to the article itself |
| `excludedUrl` | share buttons, app downloads, email addresses hidden by Cloudflare, `/category/`, `/tag/`, `/author/` pages |
| `duplicate` | a URL already kept earlier in the article |

The context sentence is the sentence in the link's paragraph that contains the link text, without breaking on abbreviations like "Sept." or "Rep.".

**Reading metadata** (`src/extract/metadata.js`)

Each value comes from the first place that has it, and the title and date record which one that was:

- **Title:** schema headline, `og:title`, `twitter:title`, first `<h1>`, `<title>`
- **Date:** schema `datePublished`, then common published-time meta tags
- **Site:** schema publisher, `og:site_name`, then the domain
- **Author:** schema author(s), then `meta[name="author"]`

### Crawling

`src/crawl/crawler.js` runs a **breadth-first** crawl from one article. The start page is depth 0, the pages it links to are depth 1, and the pages *those* link to are depth 2.

- Each queued url carries its own depth. Taking from the front of the queue and adding to the back means every depth-1 page is visited before any depth-2 page, so when the page cap cuts a crawl short, the deepest pages are the ones left out.
- Urls are compared after normalizing (`src/url/normalizeUrl.js`), and are marked as seen when they're **queued**. Pages that link to each other in a loop, or a page linked from many places, are only fetched once. Two urls that redirect to the same page become one page.
- **Every fetched page is kept**, including ones that couldn't be fetched (`failed`, `timedOut`, `notHtml`) or had no article (`noArticle`), so gaps in the trail stay visible. If the start page can't be fetched, the investigation is `failed`.
- Pages at the deepest level are fetched for their title and date, but their links aren't followed.
- **robots.txt** is checked right before each page is fetched (see [robots.txt](#robotstxt)). Pages it disallows become pages with status `blockedByRobots`, aren't requested and don't use up the page cap.
- **Rate limiting** (see [Rate limiting](#rate-limiting)): before each fetch, the crawler waits until at least 1 second has passed since its last request to that host finished, or longer if robots.txt asks for it.
- **Out-of-scope links** (see [Scope](#scope)) become pages with status `outOfScope` as soon as they're found. They're never requested or queued, so they don't use up the page cap, but the link to them is kept in the graph.
- The **page cap** (`--max-pages`, default 25) counts every fetch (request made), failed ones included. When it stops a crawl, the pages that were found but not visited are counted and reported.
- The **time limit** (90 s) is checked before each page is started. When it stops a crawl, the pages still queued are counted and reported the same way. A page already started is finished, so a crawl can run a few seconds past 90 s. See [Speed](#speed).
- **Progress** comes through two callbacks. `onPage` is called after each page, with the page, for the command line's progress line. `onProgress` is called before each page is started, with `{ fetched, waiting, maxPages }`, for the [server's progress](#api): by then the last page's links are queued, so `fetched + waiting` is every page found so far, the one about to be fetched included.
- The result is an **Investigation** (status, times, pages fetched, time spent waiting between requests, pages left unvisited, why it stopped), the **Pages** visited, and the **Links** between them. Links to pages that were never visited are left out of the graph and counted instead.

```
[ 3/25] depth 1  ok              https://www.example.com/...      <- progress, on stderr
[ -/25] depth 1  blockedByRobots https://www.example.org/...      <- "-": not fetched, no cap used
====================================================================================================
Crawl: https://www.example.com/news/some-article
====================================================================================================
Status:    done, 18 pages in 21.4s (19 fetched, 11.2s waiting between requests, depth 2, cap 25)
Stopped:   page cap reached, 6 pages found but not visited
Links:     22 between these pages
Skipped:   2 out of scope (social media, pdfs, paper sites), 1 blocked by robots.txt; kept as pages, not followed

Depth 1
   2. [ok] City releases bridge inspection report
       https://www.citygov.example/inspections/2026
       City of Example | 2026-09-12 (schema:datePublished)
       from #1 "the inspection report says"
```

### Scope

v1 follows news articles and other web pages. `shouldFollow(url)` in `src/crawl/scope.js` decides from the url alone, with no request, what's out of scope:

| Out of scope | Matched by | Example `error` |
|---|---|---|
| Social media | x.com, twitter.com, t.co, facebook.com, instagram.com, reddit.com, tiktok.com, youtube.com, youtu.be | `Out of scope: social media (x.com), not fetched` |
| Academic papers | doi.org, arxiv.org | `Out of scope: academic paper (doi.org), not fetched` |
| PDFs | the url's path ends in `.pdf` (any case; the `?query` is ignored) | `Out of scope: pdf, not fetched` |

- A site matches its own domain and all its subdomains (`www.`, `m.`, `old.reddit.com`), but not look-alikes: the host must equal `x.com` or end in `.x.com`, so `notx.com` doesn't match.
- PDFs whose url doesn't end in `.pdf` are still caught by `fetchHtml`'s content-type check, and come out as `notHtml`.
- A link that only reaches an out-of-scope site **after a redirect** (a link shortener pointing at x.com) has to be fetched to find that out. That page is marked `outOfScope` (`reached through a redirect`), nothing from it is used, and its links aren't followed. That fetch counts toward the page cap.
- If the **start url** is out of scope, nothing is requested and the investigation is `failed`.

### robots.txt

A site's `/robots.txt` says which parts of it crawlers may visit. ClaimTrace reads it with its own parser (`src/crawl/robots.js`), following [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309):

- **Which rules apply:** groups for `ClaimTraceBot` (any case) if there are any, otherwise the `*` groups. The two are never mixed: a site with rules just for ClaimTraceBot has said everything it wants to say to us.
- **Which rule wins:** the longest matching pattern, so `Allow: /private/press/` beats `Disallow: /private/`. On a tie, Allow wins. `*` matches anything, and `$` at the end means "the url ends here". The query string is matched too (`Disallow: /search?`).
- **`Crawl-delay`** isn't in the standard, but many sites use it to ask for seconds between requests. It's read and used for [rate limiting](#rate-limiting); if several groups apply, the longest delay is used.

`src/crawl/robotsChecker.js` downloads each site's robots.txt **once per crawl**, the first time one of its pages is about to be fetched. A site is one origin (protocol + host + port), so `http://`, `https://` and `www.` each have their own file. What the response means:

| robots.txt response | Result |
|---|---|
| 2xx | its rules are used |
| 4xx (404, 403...) | no rules: everything is allowed |
| 429, 5xx, unreachable, timed out, over 500 KiB | the whole site is skipped: the standard says to assume everything is disallowed when robots.txt can't be read |
| 2xx with a `Crawl-delay` over 10 s | the whole site is skipped: waiting that long between pages would use up most of a crawl's time |

The page's `error` says why it was blocked, e.g. `Blocked by robots.txt (Disallow: /private/), not fetched` or `Site skipped: robots.txt answered 503, not fetched`. A link that only reaches a disallowed page **after a redirect** is fetched (fetch follows redirects by itself), then marked `blockedByRobots` with nothing from it used. If the **start url** is disallowed, nothing is fetched and the investigation is `failed`.

robots.txt is always downloaded live, even with `--cache`.

### Rate limiting

A crawler can send requests much faster than a person clicking links, so ClaimTrace slows itself down for each site. `src/crawl/rateLimiter.js` remembers when the last request to each host finished, and makes the next request to that host wait:

- **At least 1 second**, or the site's robots.txt `Crawl-delay` if that's longer (`Crawl-delay: 5` = 5 s). A `Crawl-delay` over 10 s skips the site instead (see the table above).
- **Measured from when the last request finished**, not when it started, so a site that took 8 s to answer still gets its full second of rest.
- **Per host:** `www.example.com` and `example.com` wait separately; `http` and `https` on the same host share one wait. Requests to different hosts don't wait for each other's timers, so a crawl that moves between sites barely waits at all. But the crawler fetches **one page at a time**, so while it waits for one host the whole crawl pauses, even if the next page in the queue is on another site (see [Speed](#speed) for why that's fine for now).
- After a **redirect**, both the host asked for and the host it ended on wait before their next request.
- Pages from the **dev cache** weren't requested, so they don't count and don't wait. Pages that are out of scope or blocked by robots.txt aren't requested either.
- robots.txt downloads aren't spaced out: there's one per site, before its Crawl-delay is known.

Waits of 2 s or more get a line in the progress output, so a long Crawl-delay doesn't look like the crawl froze:

```
[ 4/25] depth 1  ok              https://www.example.org/news/one
        waiting 9.8 s before the next request to www.example.org (its robots.txt asks for 10 s between requests)
[ 5/25] depth 1  ok              https://www.example.org/news/two
```

The clock and the sleep are passed in, so the tests check every wait with a fake clock and never really sleep. The CLI tests turn the 1 s wait off with `CLAIMTRACE_MIN_DELAY_MS=0` (all their pages come from one local server), except one test that checks the real wait happens.

### Speed

The goal is a depth-2, 25-page crawl in about a minute. Real crawls of the sample articles (live, no cache, November 2026), timed by part:

| Start article | Total | Fetching | Waiting between requests | robots.txt | Fetched / pages |
|---|---|---|---|---|---|
| CBS News | 22.4 s | 5.4 s | 13.1 s | 2.4 s | 25 / 32 (page cap reached) |
| CNN live blog | 16.0 s | 4.9 s | 9.6 s | 0.7 s | 15 / 22 |
| Fox News | 9.7 s | 4.0 s | 4.3 s | 0.9 s | 12 / 15 |
| NBC News live blog | 5.3 s | 2.7 s | 0.7 s | 1.6 s | 5 / 10 |

- **Waiting is the biggest part**, because most links stay on one or two sites (17 of the CBS crawl's 25 fetches were on cbsnews.com). Fetching several pages at once wouldn't change that: each site still gets one request a second. So the crawler stays one page at a time, which also keeps the order of pages the same on every run.
- **The risk is slow sites**, not normal ones: 25 pages that each take the full 10 s timeout would take over 4 minutes. The **90 s time limit** (`CRAWL_DEFAULTS.timeLimitMs`) stops a crawl like that and reports what was left:

```
Status:    done, 15 pages in 8.6s (8 fetched, 7.0s waiting between requests, depth 2, cap 25)
Stopped:   time limit reached (8 s), 18 pages found but not visited
```

(a real CBS crawl with the limit set to 8 s to show it; the default is 90 s and there's no option to change it.)

### When a page can't be used

Every page gets a `fetchStatus`. A page that couldn't be fetched stays in the results with an `error` saying why, instead of disappearing.

| `fetchStatus` | Meaning | Example `error` |
|---|---|---|
| `ok` | fetched, article body found | |
| `noArticle` | fetched, but no article body (a homepage, a government landing page) | |
| `failed` | couldn't be fetched | `Response failed: 404 Not Found`, `Fetch failed: site not found (ENOTFOUND)`, `Page too large: over 20,971,520 bytes` |
| `timedOut` | the site took more than 10 s to answer or to send the whole page | `Timed out after 10 s` |
| `notHtml` | the link leads to a PDF, image or other file, not a web page | `Not a web page: application/pdf` |
| `outOfScope` | social media, a PDF or a paper site, not fetched (see [Scope](#scope)) | `Out of scope: social media (x.com), not fetched` |
| `blockedByRobots` | the site's robots.txt disallows it, or couldn't be read (see [robots.txt](#robotstxt)) | `Blocked by robots.txt (Disallow: /private/), not fetched` |

`fetchHtml` (`src/fetch/httpClient.js`) enforces the limits in `FETCH_LIMITS`:

- **Timeout:** one 10-second timer (`AbortSignal.timeout`) covers the whole request: connecting, redirects and reading the page. A site that answers but then stalls halfway through still times out.
- **Content type:** checked as soon as the headers arrive. Only `text/html` and `application/xhtml+xml` are read; anything else is cancelled before its content downloads. A response with no content type is read and left to the parser.
- **Size cap:** 20 MB, well above the largest real article seen so far (a 6.3 MB live blog). The `Content-Length` header is checked first, but since it can be missing or wrong, the page is also read in chunks and counted, stopping as soon as it goes over.
- **Readable network errors:** fetch reports every network problem as just "fetch failed". The real reason is in `error.cause.code` (`ENOTFOUND`, `ECONNREFUSED`, certificate errors...), which is turned into a short message.

### JSON output

`--json <file>` saves a crawl to a file as well as printing the report (`src/output/jsonWriter.js`). The file is exactly what `crawl()` returns, `{ investigation, pages, links }`: the same shape the [database](#database) stores and reads back, and that the [API](#api) returns. A trimmed example from a real crawl:

```json
{
  "investigation": {
    "startUrl": "https://www.cbsnews.com/news/hegseth-fort-hood-shooter-execution-public-nidal-hasan/",
    "maxDepth": 1,
    "maxPages": 6,
    "timeLimitMs": 90000,
    "status": "done",
    "startedAt": "2026-11-16T01:05:09.148Z",
    "finishedAt": "2026-11-16T01:05:11.347Z",
    "pagesFetched": 6,
    "unfollowed": 7,
    "waitedMs": 0,
    "stopReason": "pageCap"
  },
  "pages": [
    {
      "url": "https://www.cbsnews.com/news/hegseth-fort-hood-shooter-execution-public-nidal-hasan/",
      "requestedUrl": "https://www.cbsnews.com/news/hegseth-fort-hood-shooter-execution-public-nidal-hasan/",
      "depth": 0,
      "fetchStatus": "ok",
      "statusCode": 200,
      "error": null,
      "title": "Fort Hood shooter's execution will be livestreamed, Pentagon says",
      "titleSource": "schema:headline",
      "siteName": "CBS News",
      "author": "Eleanor Watson, Joe Walsh",
      "date": "2026-10-08T21:42:00.000Z",
      "dateSource": "schema:datePublished"
    },
    {
      "url": "https://www.supremecourt.gov/DocketPDF/24/24-5225/321399/20240801144159941_Hasan%20SCOTUS%20Petition.pdf",
      "requestedUrl": "https://www.supremecourt.gov/DocketPDF/24/24-5225/321399/20240801144159941_Hasan%20SCOTUS%20Petition.pdf",
      "depth": 1,
      "fetchStatus": "outOfScope",
      "statusCode": null,
      "error": "Out of scope: pdf, not fetched",
      "title": null,
      "titleSource": null,
      "siteName": null,
      "author": null,
      "date": null,
      "dateSource": null
    }
  ],
  "links": [
    {
      "source": "https://www.cbsnews.com/news/hegseth-fort-hood-shooter-execution-public-nidal-hasan/",
      "target": "https://www.cbsnews.com/texas/news/nidal-hasan-execution-date-fort-hood-firing-squad-october-2026/",
      "linkText": "faces a firing squad on Dec. 3",
      "contextSentence": "The U.S. military plans to livestream the execution of Nidal Hasan, ... when he faces a firing squad on Dec. 3, a Pentagon official said.",
      "isInternal": true
    }
  ]
}
```

**investigation** (one crawl)

| Field | Meaning |
|---|---|
| `startUrl`, `maxDepth`, `maxPages`, `timeLimitMs` | what the crawl was asked to do |
| `status` | `done`, or `failed` if the start page couldn't be fetched. A crawl the server hasn't finished yet is `queued` (waiting its turn) or `running` |
| `startedAt`, `finishedAt` | ISO times |
| `pagesFetched` | requests made (counts toward `maxPages`) |
| `unfollowed` | pages found but not visited because of the page cap or the time limit |
| `waitedMs` | time spent waiting between requests to the same site |
| `stopReason` | `complete`, `pageCap` or `timeLimit`; for a `failed` crawl that never finished, `interrupted` (the server stopped first) or `error` (the crawl itself threw). Those two have no pages. `null` until the crawl finishes |

**pages** (the graph's nodes, in the order they were visited)

| Field | Meaning |
|---|---|
| `url` | the page's address after redirects; unique within a crawl |
| `requestedUrl` | the address that was linked to (differs from `url` after a redirect) |
| `depth` | links away from the start page (0, 1 or 2) |
| `fetchStatus`, `statusCode`, `error` | what happened when fetching it (see [When a page can't be used](#when-a-page-cant-be-used)) |
| `title`, `siteName`, `author`, `date` | from the page, `null` when unknown or when the page wasn't fetched; never guessed |
| `titleSource`, `dateSource` | where the title and date were found, e.g. `schema:datePublished` |

**links** (the graph's edges)

| Field | Meaning |
|---|---|
| `source`, `target` | the `url` of the page the link is on, and of the page it reached |
| `linkText`, `contextSentence` | the link's text and the sentence around it |
| `isInternal` | true when both pages are on the same site |

A link means "links to", nothing more. Links point at pages by url because a url appears only once in a crawl; in the [database](#database) each page also has an id of its own.

- `--json` only works with `--depth`, and with **one** url: one file holds one investigation. With more urls nothing is fetched and the command exits with an error.
- An existing file is replaced. A crawl whose start page failed is still saved, since that's a result too.
- If the file can't be written (a missing folder, no permission), the report is still printed, then the command explains why and exits with 1.

### Database

Crawls can be saved in a SQLite database (`src/db/`) and read back later, after the program has stopped and started again, exactly as they were saved.

**From the command line:**

- `--save` (with `--depth`) saves each crawl after printing its report, and says its id: `Saved:     investigation 3 (show it again with --show 3)`. It works with several urls (one investigation each) and alongside `--json`. The database is opened before crawling starts, so a database that can't be used stops the command before anything is fetched. If saving fails, the report is already on screen; the command explains why and exits with 1.
- `--list` lists the saved investigations, newest first: id, start time (UTC, as stored), status, depth, number of pages, and the start page's title with its url underneath.
- `--show <id>` prints the saved investigation's report again, exactly as the crawl printed it, without fetching anything. With `--json <file>` it also writes the investigation to a file: the same as the crawl's `--json` file, plus the investigation's `id`.
- `--list` and `--show` don't fetch anything, so they can't be combined with urls, `--file`, `--depth`, `--max-pages`, `--cache` or `--save`.
- The database file is `data/claimtrace.db` in the project folder (git-ignored), wherever the command is run from. Set `CLAIMTRACE_DB` to use another file; the tests do, so they never touch yours. The file is only created when `--save`, `--list` or `--show` is used.
- Node prints a warning that `node:sqlite` is experimental; the npm scripts turn it off (`--disable-warning=ExperimentalWarning`). Running `node src/cli.js` directly shows it once, harmlessly.

**Why SQLite.** SQLite keeps the whole database in one file, which ClaimTrace reads and writes directly: there's no database server to install or run, and Node includes it (`node:sqlite`, Node 22.13+), so it adds no dependency. Once ClaimTrace is a website, visitors reach the data through its server, which opens the file on its own disk, so one server and one file serve everyone. A setup with several servers, or a host with no disk that lasts, would need a database server such as Postgres instead. All database code stays in `src/db/` and its functions are async (although SQLite doesn't need it), so that change would stay there.

**The tables** ([diagram](docs/diagrams/database.svg), SQL in `src/db/schema.sql`) hold the same data as the [JSON output](#json-output): one row per investigation, page and link, with columns named in snake_case (`start_url` for `startUrl`). Each rule below writes down something the crawler already guarantees, so a bug that breaks one makes the save fail instead of storing bad data:

| Rule | Why |
|---|---|
| `pages.investigation_id` → `investigations`, `links.source_page_id` and `target_page_id` → `pages` (foreign keys) | a page can't belong to an investigation that doesn't exist, and a link can't point at a page that doesn't |
| `ON DELETE CASCADE` | deleting an investigation deletes its pages, and deleting a page deletes the links to and from it |
| `UNIQUE (investigation_id, url)` | a url appears once per crawl. The same url found by two investigations is two rows: each crawl keeps what it saw, since titles and dates change |
| `UNIQUE (source_page_id, target_page_id)`, `CHECK (source_page_id != target_page_id)` | each link is kept once, and a page never links to itself |
| `NOT NULL` only where there's always a value | title, author, date and the like can be `null`, meaning unknown, never guessed |
| `STRICT` tables, `is_internal` is 0 or 1 | SQLite normally stores any value in any column; `STRICT` makes it check types. It has no true/false type |

Links have no `investigation_id` of their own: a link belongs to its source page's investigation, and storing it twice would let the two disagree. Status values (`fetch_status`, `status`, `stop_reason`) aren't checked by the database, so the lists in `src/models/` stay the only place to change them. An index on `links.target_page_id` makes "links to this page" as quick to find as "links from this page".

**Saving a crawl** (`saveCrawl` in `src/db/investigationStore.js`) writes the investigation, then its pages in visit order, then its links, and returns the new investigation's id:

- Each row needs an id from the row before it. SQLite picks a page's id when it's inserted, so while the pages go in, a lookup from url to new page id is filled, and each link's source and target urls are turned into page ids with it. The lookup only holds this crawl's pages, so a link can't end up pointing at another investigation's page.
- It's one transaction: if anything fails part way (a link to a url that isn't one of the pages, a value a table refuses), everything already written for that crawl is undone, so the database never holds half a crawl.
- The SQL uses named parameters (`:startUrl`) filled from the page and investigation objects. A field the database has no column for is refused ("Unknown named parameter"), so a new field added to a model can't be silently dropped.

**Saving a crawl in two parts**, for crawls the server runs in the background (Milestone 5). The server has to answer with an id straight away, long before the crawl is done:

- `addInvestigation(db, investigation)` saves just the investigations row (status `queued` or `running`, no pages) and returns its id.
- `markRunning(db, id)` changes a `queued` investigation to `running` when its turn comes, with `started_at` set to that moment. Anything that isn't queued throws.
- `finishCrawl(db, id, result)` fills it in when the crawl is done, in one transaction: an `UPDATE` sets every investigation column from the crawl's own investigation (so `started_at` is when the crawl really started, not when it was asked for), then the pages and links go in exactly as `saveCrawl` puts them (both share one helper). The `UPDATE` only matches a row that's still `queued` or `running`, and finishing an unknown or already finished investigation throws, so a crawl's pages can never be added twice. A failure part way undoes the `UPDATE` too, leaving the investigation unfinished.
- `failInvestigation(db, id, { stopReason })` marks one `queued` or `running` investigation as `failed` (stop reason `error` when the crawl or saving it threw). It answers `false` rather than throwing when the investigation is already finished: it's called after something has already gone wrong, and a row that was marked interrupted in the meantime is no reason to fail again.
- `markUnfinishedInterrupted(db)` marks every `queued` or `running` investigation as `failed` with `stopReason` `interrupted`. A crawl only lives inside the server that started it, so when the server starts again, those are crawls that died with the old one. They aren't run again on their own: that would be surprising, and a page that crashed the server would crash it on every restart.
- A test checks that `addInvestigation` + `finishCrawl` reads back exactly like `saveCrawl` of the same crawl.

**Reading it back** (`loadCrawl` and `listInvestigations` in the same file):

- `loadCrawl(db, id)` returns the crawl in exactly the shape `crawl()` returns, plus the investigation's `id`, or `null` if there's no such investigation. `AS` renames each column back to its field (`start_url AS startUrl`), and the columns come out in the models' field order, so a crawl read back writes out as the same JSON as `--json`. Links are read with `pages` joined in twice, once for each end, to turn the two page ids back into urls. The reads share one transaction, so they all see the database at the same moment.
- `listInvestigations(db)` sums up every investigation, newest first: id, start url, the start page's title, status, start time, depth and number of pages. The page count comes from a `LEFT JOIN` with `GROUP BY` (`LEFT` so an investigation with no pages still appears, with 0), and the title from a subquery that picks the start page.
- A test saves a crawl to a database file, closes it, opens it again and reads the crawl back: it has to match the original field for field.

**Opening the database** (`openDatabase` in `src/db/database.js`):

- Creates the file and its folder if they aren't there yet.
- Turns on foreign keys. SQLite only enforces them on connections that ask (`PRAGMA foreign_keys = ON`), so every connection does.
- Makes a write wait its turn. SQLite lets one connection write at a time, and by default a second one fails at once with "database is locked" (say, the CLI's `--save` while the server is saving a crawl). `PRAGMA busy_timeout = 5000` makes it wait up to 5 s instead. A test holds the write lock from a second process to check this.
- Checks the schema version, a number SQLite stores in the file (`PRAGMA user_version`). A new database (version 0) gets the tables; one with the current version is used as it is; one made for a different version is refused with a message rather than guessed at.
- Creates the tables and sets the version in one transaction, so a failure part way leaves an empty database, never half a schema.

### API

The web API (`src/server/api.js`) is how the page will start investigations and read them back. It's built on Node's own `node:http`, with no framework: the routing, reading the JSON body and the error answers are written out in `api.js` and `src/server/httpJson.js`, so every part of a request can be followed. [Running the server](#running-the-server) says how to start it.

| Request | Answer |
|---|---|
| `POST /api/investigations` with `{ "url": "https://...", "depth": 2 }` | `202 Accepted`, `Location: /api/investigations/7`, `{ "id": 7, "status": "running", "queuePosition": null }` |
| `GET /api/investigations/7` | `200`, `{ investigation, progress, pages, links }` |
| `GET /api/investigations` | `200`, `{ "investigations": [ ... ] }`, newest first (the fields `--list` shows) |

**Starting an investigation** doesn't wait for the crawl, which can take a minute and a half. The request is checked ([Checking requests](#checking-requests)), the crawl goes to the [crawl runner](#background-crawls), and the answer is `202 Accepted`, meaning "taken on, not done yet", rather than `201 Created`, which would mean the thing is ready. `Location` says where to look; `status` is `running` if it started straight away, or `queued` with its `queuePosition` (1 = next).

**Reading one back** gives the same `{ investigation, pages, links }` as a [`--json` file](#json-output), with the investigation's `id`, plus `progress`:

```json
{
  "investigation": { "id": 7, "startUrl": "https://...", "status": "running", "finishedAt": null, ... },
  "progress": { "queuePosition": null, "pagesFetched": 8, "pagesWaiting": 11, "maxPages": 25, "elapsedMs": 9420 },
  "pages": [],
  "links": []
}
```

While the crawl is queued or running, `progress` says how far it has got and `pages` and `links` are empty. Once `status` is `done` or `failed`, `progress` is `null` and the whole crawl is there.

| `progress` field | |
|---|---|
| `queuePosition` | place in line (1 = next), `null` once it's running |
| `pagesFetched` | pages fetched so far (the 25-page cap counts these) |
| `pagesWaiting` | pages found and not fetched yet, the one being fetched now included. So `pagesFetched + pagesWaiting` is every page found so far, the "19" in "fetched 8 of 19": it grows as links turn up, can shrink when a waiting page turns out to be blocked or a repeat, and can go past `maxPages`, where the crawl stops |
| `maxPages` | the page cap |
| `elapsedMs` | how long it has been running, by the server's clock (a visitor's clock could be minutes off), `null` while it's waiting in line |

 A `failed` investigation is still a `200`: the request worked, and the failure is what it found. The page will ask every second or so until the status changes.

**Errors** are always `{ "error": "a sentence" }`, written to be shown to the visitor as they are:

| Status | When |
|---|---|
| `400` Bad Request | the body is empty, not UTF-8 or not valid JSON, or a value can't be used (the [validation](#checking-requests)'s own sentence). Also a body cut off because the visitor hung up: that's their connection, not a bug, so it isn't logged as one |
| `404` Not Found | no investigation with that id, an id that can't exist (`abc`, `07`), or a path that isn't there |
| `405` Method Not Allowed | the path exists but not with that method (`DELETE /api/investigations/7`); `Allow` lists the methods it takes |
| `413` Content Too Large | the body is over 10 KB, judged by `Content-Length` before anything is read, or counted as it arrives when it's sent in chunks; the connection is closed after |
| `415` Unsupported Media Type | the body isn't sent as `Content-Type: application/json` |
| `503` Service Unavailable | 5 investigations are already waiting; `Retry-After: 60` |
| `500` Internal Server Error | a bug or a database failure. The answer only says "Something went wrong on the server."; the real error goes to the server's log, since its message and stack would show how the server works inside |

Every answer also has `Cache-Control: no-store`, so a browser asking for the same investigation every second always gets the latest progress, and `X-Content-Type-Options: nosniff`, so browsers take it as the JSON it says it is. The JSON is indented like `--json` files, to read well with `curl`.

#### A real run with curl

This is one investigation from start to finish, run on 2026-11-28 against a CNN live blog from `examples/articles.txt`, with the database in a temporary folder. The answers are real; long parts are cut to `...`.

**1. Start the server** (see [Running the server](#running-the-server)):

```bash
CLAIMTRACE_DB=/tmp/walkthrough.db npm run serve
```

**2. Start an investigation.** `-i` shows the headers. The answer comes back in 22 ms, long before the crawl is done:

```bash
curl -i -X POST http://127.0.0.1:3000/api/investigations \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://www.cnn.com/2026/10/09/weather/live-news/hurricane-isaias-gulf-storm", "depth": 2}'
```

```
HTTP/1.1 202 Accepted
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
X-Content-Type-Options: nosniff
Location: /api/investigations/1

{
  "id": 1,
  "status": "running",
  "queuePosition": null
}
```

`queuePosition` is `null` because nothing was ahead of it, so it started straight away.

**3. Ask how it's going**, at the address `Location` gave. Asked twice, 3 seconds apart, while it ran (only `status` and `progress` shown; `pages` and `links` were `[]` both times):

```bash
curl http://127.0.0.1:3000/api/investigations/1
```

```
"status": "running", "progress": { "queuePosition": null, "pagesFetched": 5, "pagesWaiting": 7, "maxPages": 25 }
"status": "running", "progress": { "queuePosition": null, "pagesFetched": 9, "pagesWaiting": 7, "maxPages": 25 }
```

(This run was before Milestone 7, when `pagesWaiting` ran one page behind and `progress` had no `elapsedMs`. Now [`crawl()`](#crawling) reports progress before each page, once the last page's links are queued, and `elapsedMs` is there too.)

**4. Once it's done**, 12 seconds after it started, the same request returns the whole crawl, and `progress` is `null`:

```json
{
  "investigation": {
    "id": 1,
    "startUrl": "https://www.cnn.com/2026/10/09/weather/live-news/hurricane-isaias-gulf-storm",
    "maxDepth": 2,
    "maxPages": 25,
    "timeLimitMs": 90000,
    "status": "done",
    "startedAt": "2026-11-28T18:48:39.814Z",
    "finishedAt": "2026-11-28T18:48:52.103Z",
    "pagesFetched": 16,
    "unfollowed": 0,
    "waitedMs": 9407,
    "stopReason": "complete"
  },
  "progress": null,
  "pages": [
    {
      "url": "https://www.cnn.com/2026/10/09/weather/live-news/hurricane-isaias-gulf-storm",
      "requestedUrl": "https://www.cnn.com/2026/10/09/weather/live-news/hurricane-isaias-gulf-storm",
      "depth": 0,
      "fetchStatus": "ok",
      "statusCode": 200,
      "error": null,
      "title": "At least 4 dead as Isaias pushes farther inland across Southeast",
      "titleSource": "schema:headline",
      "siteName": "CNN",
      "author": "Tori B. Powell, Eduardo Cuevas, ...",
      "date": "2026-10-09T07:05:28.672Z",
      "dateSource": "schema:datePublished"
    },
    {
      "url": "https://poweroutage.us/area/state/florida",
      "depth": 1,
      "fetchStatus": "failed",
      "statusCode": 403,
      "error": "Response failed: 403 Forbidden",
      "title": null,
      "date": null,
      ...
    },
    {
      "url": "https://www.energy.gov/articles/energy-department-authorizes-strategic-petroleum-reserve-exchange-address-supply",
      "depth": 1,
      "fetchStatus": "ok",
      "title": "Energy Department Authorizes Strategic Petroleum Reserve Exchange to Address Supply Disruptions Due to Hurricane",
      "siteName": "Energy.gov",
      "author": null,
      "date": "2026-10-08T13:15:10.000Z",
      "dateSource": "schema:datePublished",
      ...
    },
    {
      "url": "https://www.congress.gov/94/statute/STATUTE-89/STATUTE-89-Pg871.pdf",
      "depth": 2,
      "fetchStatus": "outOfScope",
      "statusCode": null,
      "error": "Out of scope: pdf, not fetched",
      ...
    },
    ... 18 more
  ],
  "links": [
    {
      "source": "https://www.cnn.com/2026/10/09/weather/live-news/hurricane-isaias-gulf-storm",
      "target": "https://www.energy.gov/articles/energy-department-authorizes-strategic-petroleum-reserve-exchange-address-supply",
      "linkText": "said in a statement.",
      "contextSentence": "... the Energy Department said in a statement.",
      "isInternal": false
    },
    ... 20 more
  ]
}
```

It found 22 pages but fetched 16: the other 6 are pdfs and a Facebook post, kept as `outOfScope` pages without being requested. The 403 page is still in the list, as a gap in the trail rather than a missing piece. 9.4 of the 12.3 seconds were spent waiting between requests to the same site ([Speed](#speed)).

**5. List every investigation:**

```bash
curl http://127.0.0.1:3000/api/investigations
```

```json
{
  "investigations": [
    {
      "id": 1,
      "startUrl": "https://www.cnn.com/2026/10/09/weather/live-news/hurricane-isaias-gulf-storm",
      "title": "At least 4 dead as Isaias pushes farther inland across Southeast",
      "status": "done",
      "startedAt": "2026-11-28T18:48:39.814Z",
      "maxDepth": 2,
      "pageCount": 22
    }
  ]
}
```

**6. Requests that can't be used** get a status and a sentence:

| Request | Answer |
|---|---|
| `POST` with `"url": "cnn.com/2026/10/09/weather"` | `400` `"url" isn't a full web address: it should start with http:// or https://, like https://www.example.com/story` |
| `POST` with `"depth": "2"` | `400` `"depth" must be the number 1 or 2 (got "2")` |
| `GET /api/investigations/999` | `404` `No investigation with id 999` |
| `DELETE /api/investigations/1` | `405`, `Allow: GET`, `DELETE isn't allowed on /api/investigations/1 (only GET)` |

**7. The server's log** for all of that, ending with Ctrl+C (three of the `GET` lines while it ran left out, and the database path shortened). Since Milestone 7 the server doesn't log a `GET /api/investigations/1` answered `200` at all, since the page asks for one every second ([Running the server](#running-the-server)), so today the two `GET /api/investigations/1 200` lines wouldn't be there:

```
2026-11-28T18:48:35.102Z  listening on http://127.0.0.1:3000 (database /tmp/walkthrough.db)
2026-11-28T18:48:39.814Z  crawl 1 started: https://www.cnn.com/2026/10/09/weather/live-news/hurricane-isaias-gulf-storm
2026-11-28T18:48:39.834Z  POST /api/investigations 202 22 ms
2026-11-28T18:48:42.388Z  GET /api/investigations/1 200 1 ms
2026-11-28T18:48:52.107Z  crawl 1 finished: done, 22 pages
2026-11-28T18:48:52.620Z  GET /api/investigations/1 200 1 ms
2026-11-28T18:48:52.657Z  GET /api/investigations 200 1 ms
2026-11-28T18:48:59.536Z  POST /api/investigations 400 1 ms
2026-11-28T18:48:59.544Z  POST /api/investigations 400 1 ms
2026-11-28T18:48:59.551Z  GET /api/investigations/999 404 0 ms
2026-11-28T18:48:59.559Z  DELETE /api/investigations/1 405 0 ms
2026-11-28T18:49:07.321Z  stopping (SIGINT): no new requests or crawls
2026-11-28T18:49:07.321Z  stopped
```

How the pieces fit together on the server: [API sequence diagram](docs/diagrams/api-sequence-diagram.svg).

#### Not there yet

A limit on how often one visitor can start investigations (the 5-crawl line is the only guard for now). The page that uses the API ([Following an investigation](#following-an-investigation)) is sent by this same server ([The page's files](#the-pages-files)), so its requests need no CORS.

### The page's files

The graph page (Milestone 6) is plain HTML, JavaScript and CSS in `public/`, sent by the same server as the API (`src/server/staticFiles.js`). One server for both means the page's requests to `/api/...` go back to the address the page came from, which browsers allow without any CORS setup.

| Request | Answer |
|---|---|
| `GET /` | `public/index.html`, the page |
| `GET /app.js`, `GET /graph/draw.js`, ... | the file at that path in `public/` |
| `GET /vendor/d3.min.js` | [D3](https://d3js.org), from `node_modules/d3/dist/` |

- **Libraries come from npm, through our server**, not a CDN: the version is the one in `package-lock.json`, it works offline and in tests, and visitors' browsers never contact anyone else. Only the files listed in `VENDOR_FILES` can be asked for; nothing else in `node_modules` is reachable.
- **The path is the visitor's text, so it's checked before any file is opened** (`resolvePublicFile`). It's percent-decoded, and refused if it holds a NUL byte or any part starting with a dot: that covers `..` (the folder above) however it's written (`/../`, `%2e%2e`, `..%2f`, `..%5c`), and hidden files like `.DS_Store`. The file it names must then be inside `public/`, comparing whole folder names (so `public-old/` doesn't count). The tests try each of these against a real server with a secret file next to `public/`.
- **Only known types are sent** (`.html`, `.js`, `.css`, `.json`, `.svg`, `.png`, `.ico`), each with its `Content-Type`. A stray backup or notes file in `public/` is never sent.
- Anything that isn't sent is the same JSON `404` as a missing file, so an answer never says what's on the server's disk. Paths under `/api` are never looked for in `public/`, so a mistyped API path is still the API's `404`.
- Files are sent with `Cache-Control: no-cache` (the browser may keep a copy but must check it's current before using it) and `nosniff`.

### How the graph page works

```mermaid
flowchart LR
    A["the address<br/>readAddress<br/>(address.js)"] -- "/" --> FORM["the form<br/>startInvestigation<br/>POST (apiClient.js)"]
    FORM -- "202: pushState<br/>/?investigation=7" --> A
    A -- "/?investigation=7" --> P["getInvestigation<br/>GET (apiClient.js)"]
    P --> N{"nextPoll<br/>(polling.js)"}
    N -- "queued / running<br/>progressText" --> W["setTimeout<br/>1 s, or 2-16 s<br/>after a failure"]
    W --> P
    N -- "failed / gave up" --> M["the reason, and<br/>Start it again / Try again<br/>(messages.js)"]
    N -- "done" --> G
    A -- "/?demo" --> G["toGraph<br/>nodes + edges<br/>(graphModel.js)"]
    G --> L["computeLayout<br/>x = date, y from d3-force<br/>(layout.js)"]
    L --> D["drawGraph<br/>SVG, zoom, clicks<br/>(draw.js)"]
    D -- "click / Enter / Escape" --> S["select(selection)<br/>(app.js)"]
    S --> H["showSelection<br/>highlight in the graph"]
    S --> B["selectionDetails<br/>the details panel<br/>(details.js)"]
```

`public/app.js` runs it: it reads the address, follows the investigation until it's done (or loads the example), turns it into nodes and edges, works out where everything goes, and draws it. The drawing doesn't keep the selection itself; it tells `app.js` what was clicked, and `app.js`'s `select()` is the one place the selection changes, showing it in the graph and in the details panel, and moving keyboard focus. Everything except the drawing and `app.js` itself is plain functions tested in Node (`tests/public/`).

### The graph page's data

Besides real crawls, the page draws a **made-up investigation** at `/?demo` (until Milestone 10's demo investigations), `public/demo/fake-investigation.json`: a story about a bridge closing in an invented town, on reserved `.example` addresses, so no real page or quote is in the repo. It's exactly what `GET /api/investigations/:id` returns for a finished crawl, and the page loads it the same way, with `fetch()`, so connecting the real thing only changes the address.

Its 16 pages are chosen so the graph has every case to show: each fetch status (a 403, a timeout, a social post and a pdf out of scope, a page blocked by robots.txt, an image, a topic page with no article), pages that loaded but have no date, dates from different sources, a page two others link to, a depth-1 page linking another, and an oldest page from 2019. `tests/public/fakeInvestigation.test.js` checks it could have come from a real crawl: the same fields as the models in `src/models/` (so a field added there fails the test until it's added here), pages in breadth-first order with the start page first, `pagesFetched` matching the pages, no title or date on pages that weren't downloaded, every link between two pages and its link text in its sentence.

**From data to graph** (`public/graph/graphModel.js`). Plain functions with no page elements or D3, so the tests import them straight from `public/`:

- `toGraph({ pages, links })` gives one **node** per page (keyed by its url; the start page is `pages[0]`) and one **edge** per link. A page with no title is labeled by its url, and one with no site name by its host name, but its `title` stays `null` so the page can say so. A date that's missing or can't be read is `null`, never guessed, and then it has no date source. `reached` is false for pages that weren't downloaded, which the graph greys out; it follows the same rule as `wasFetched` in `src/models/page.js`, and a test checks the two agree for every status. A link to a url that isn't one of the pages throws, since the API never sends one.
- `dateExtent(nodes)` is the oldest and newest date, which the date axis has to cover (widened by a day each side if there's only one date), or `null` when no page has a date.
- `summarize(graph)` counts what the status line shows: "16 pages (10 reached) and 17 links. Dated from 2 May 2019 (marked “earliest found”) to 12 Oct 2026; 9 pages have no date."
- `earliestFound(nodes)` is the page (or pages, on a tie) with the oldest date, by day, with how many pages have a date and how many could be older ([Laying out the graph](#laying-out-the-graph)). `pageLabel(node, mode)` is what's written under a page: its site, or its title.

### Laying out the graph

The page draws the graph as SVG with [D3](https://d3js.org). Where everything goes is worked out first (`public/graph/layout.js`), then drawn (`public/graph/draw.js`), so the layout is tested without a browser: D3 is passed in, the browser giving its global `d3` and the tests the same version imported from npm.

**Left to right is time**, oldest on the left. A dated page's x is exactly its date (D3's `fx`, a fixed x the forces can't move), so where a page sits always means when it was published.

**The time scale is logarithmic**, in time before the newest page (D3's `scaleSymlog`, which is `log(1 + days)`). Sources are usually days old, with a few from years back. On a plain timeline, one page from 2019 stretches the axis over 7 years, and the made-up investigation's four pages from 30 Sep to 12 Oct 2026 land within 4 pixels of each other out of 1000. On the log scale they're at 676, 899, 923 and 1000, and 2019, 2024 and 2025 still have room at 0, 134 and 219. The axis is labeled with real dates, as precise as the distance needs ("5 Oct 2026", then "Apr 2026", then "2021"), and the legend says the further back, the more squeezed the time.

**Pages with no date go in a row of their own**, below the axis, labeled so it's clear that left and right mean nothing there. Each starts under the page that links to it, so its arrow is short.

**Up and down mean nothing**: d3-force spreads the pages out. Pages push each other away (`forceManyBody`), never overlap (`forceCollide`, with room for the label under each page), linked pages are drawn gently together (`forceLink`), and a weak pull (`forceY`) keeps them near the middle of their area. The forces run 300 steps before anything is drawn, and d3-force's randomness has a fixed seed, so the same investigation always gets the same picture. Afterwards the empty space above the highest page is cropped.

**The earliest found.** The page with the oldest date gets a green ring and the words "earliest found" above it (`earliestFound` in `graphModel.js`). That's all it claims: the oldest date among the pages this trail reached, going by the date each page gives itself. It's never called the origin, because an older page may exist that none of these link to, and pages with no date could be older too; the tooltip, the legend and the panel say so, and the panel counts the undated pages. Pages are compared by day (UTC), not to the second: dates are shown as days, and many pages only give a day (stored as midnight), so the time of day says more about a page's metadata than about which came first. On a tie, every page on that day is marked: picking one would be arbitrary, and nobody could see why it won. With no dated pages nothing is marked. The status line names it ("Dated from 2 May 2019 (marked “earliest found”) to 12 Oct 2026"). The ring and the words carry the meaning, not the colour alone. The layout keeps more room around a marked page (`TAG_ROOM` added to its collision radius), never lets it sit so high that its tag leaves the drawing, and keeps the tag when cropping. When the start article is itself the earliest, its green ring goes outside the orange one.

**What's drawn**: an arrow per link, stopping at the edge of the target's circle so the arrowhead shows. A filled circle per page that was reached, and a hollow, grey, dashed one per page that couldn't be used. A ring around the start article. Under each page, its site's name, or its title with **Label pages by: Title** (its address when it has no title), cut to 22 characters either way, so switching rewrites the labels without moving a page. Sites show where the trail goes at a glance; titles tell apart pages from one site (a real CNN crawl had seven pages labeled "Energy.gov", which became seven different titles). The choice is kept while the page is open, so the next investigation drawn uses it too, but not between visits. Hovering a page shows its title (or "No title found"), site, date with where it came from (or "Date unknown"), why it couldn't be used, and its address. Under the graph, a legend: an arrow means "links to", nothing more. On a narrow screen the graph fits the width, and zooming makes it readable. Colours are set once for light mode and once for dark.

The tests check each dated page is exactly at its date and older pages are further left, undated pages stay in their row and dated ones above the axis (also with 20 pages on one date), no two pages overlap, the same graph gives the same layout, arrows end at the circles' edges, axis ticks are inside the range and far enough apart to read, graphs with one date or no dates still work, and the earliest-found tag (one page, or two on a tie) is clear of the other pages and inside the drawing.

### Zooming and selecting

**Zoom and pan** (`d3.zoom`, rules in `public/graph/zoom.js`). Drag to move the graph; pinch, or Ctrl/⌘ + scroll, to zoom; or use the **+**, **−** and **Reset** buttons, which also work from the keyboard and on a phone. Zooming scales everything, labels included, from the whole graph up to 8 times, and the graph can't be dragged out of view.

- A plain mouse wheel scrolls the page as usual. D3 zooms on every wheel turn by default, so someone scrolling down the page would get stuck zooming the graph instead. Only Ctrl or ⌘ with the wheel zooms, which is also what a trackpad pinch sends.
- Double-click zoom is turned off, since clicking selects.

**Selecting.** Click a page or an arrow, or Tab to a page and press Enter or Space. What's selected is highlighted, along with the pages and links next to it, and everything else fades back. Clicking the background, pressing Escape or the panel's **×** clears it. Dragging doesn't select or clear anything (`d3.zoom` swallows the click that ends a drag). Each arrow has a wide invisible line on top that takes its clicks, since the visible line is too thin to hit.

**The details panel** shows what's selected (`public/graph/details.js` decides what it says, `app.js` builds it). From 1200 px wide it sits beside the graph and stays in view while the page scrolls, scrolling on its own when it's taller than the window; on a narrower screen it's under the graph. Not beside it sooner: the drawing scales with its width, labels too, and next to a 340 px panel in a 1024 px window the graph's 11 px labels would come out about 7 px.

| Selected | Shows |
|---|---|
| a page | title (or "No title found"), site, date with where it came from (or "Unknown"), whether it's the earliest found (and what that does and doesn't mean), status, and for a page that couldn't be used the crawler's reason, how far from the start it is, its address, a link to its history on the Wayback Machine, and two lists: **Links to** and **Linked from**, each link a button showing the page at its other end and the link's words |
| a link | the pages it's from and to (each a button that selects that page), whether both are on one site, its link text, and the sentence around it with the link's own words marked |

So everything is reachable from the keyboard, arrows included: a page's lists lead to its links, and a link's From and To lead to pages. Where keyboard focus goes depends on how something was selected:

| Selected by | Focus |
|---|---|
| a click or tap in the graph | stays where it is (moving it would pull a mouse user away from the graph); on a narrow screen the panel is scrolled into view if it's out of sight |
| Enter or Space on a page, or a button in the panel | moves to the panel's heading, which a screen reader reads out. A panel button that was just pressed is gone once the panel is redrawn, so focus has to be put somewhere on purpose |
| clearing it with Escape or × | goes back to the page in the graph that was selected (for a link, the page it's on) |

The panel isn't a live region: with focus moving to its heading, a screen reader would otherwise read it twice. Its buttons have no click handlers of their own. Each carries what it selects in `data-select-type` / `data-select-id`, and one listener on the panel, set up once, handles them all: a click bubbles up from the button (or the text inside it) to the panel, and `closest()` finds the button. That's **event delegation**, and it means a panel redrawn on every selection never needs its buttons wired up again.

The Wayback link (`https://web.archive.org/web/*/<address>`) only links: ClaimTrace never asks the archive anything, so it doesn't know whether any copies exist, and says so. It's offered for pages that couldn't be fetched too, since the archive may have what we couldn't get. The link's words are found in its sentence by an exact search, which works because the crawler picked that sentence as the one containing them exactly (both cleaned by the same `cleanText`); in the real CNN crawl all 21 links' words were found.

Titles, link text and sentences come from crawled pages, which could put HTML or even a script in a title, so they're always set as text (`textContent`, or strings passed to `append`, which become text nodes), never as HTML. An address is only made a link if it's `http` or `https` (a `javascript:` address would run code when clicked), and it opens in a new tab without giving that page a handle back to this one (`rel="noopener noreferrer"`).

`app.js` holds the page's state, and every change to the selection goes through one function, `select(next, how)`, which shows it in the graph and the panel and then moves focus as above. The tests cover the panel's rows and lists, the earliest-found choice, the Wayback address, the marked sentence, what a selection highlights, which addresses become links, and which mouse and touch events zoom.

### Following an investigation

Milestone 7 connects the page to real crawls. The parts that decide things are plain functions in `public/investigation/`, tested in Node like the graph's; `app.js` does the asking, the waiting and the drawing.

**The form** is at the top of every view, so another investigation can be started from anywhere: the article's address, and how far to follow its links (1 step, or 2, the default). The browser's own checks are off (`novalidate`), so the only message a visitor sees is the server's sentence ([Checking requests](#checking-requests)), shown under the form, with the cursor put back in the address box. `type="url"` still gives phones a keyboard with `/` and `.com`. While the request is out, the button says "Starting…" and can't be pressed again, and Enter doesn't send the form either. When the server takes it on (`202`), the page moves to the investigation's own address with `history.pushState`: the address bar changes, nothing is reloaded, and Back returns to where the visitor was.

**What the page shows comes from its address**, read when it loads and again whenever Back or Forward changes it (`popstate`):

| Address | Shows |
|---|---|
| `/` | the form |
| `/?investigation=7` | investigation 7: followed until it has finished, then drawn (at once if it already has) |
| `/?demo` | the made-up investigation, labeled as made up |
| `/?investigation=abc` | that it isn't an investigation's number |

Work that waits, like loading the example, notes which view it was started for, and does nothing if the visitor has moved on by the time it's back, so a late answer never draws over what they're looking at now. The zoom buttons and Escape are set up once and act on whatever is drawn at the time.

**Following an investigation** (`followInvestigation` in `app.js`). It asks `GET /api/investigations/7`, hands the answer to `nextPoll`, and does what it says:

- **Queued or running:** show the progress line and ask again a second later. The next question is set up with `setTimeout` once each answer is back, never on a fixed beat (`setInterval`), so a slow answer can't have the next question sent before it arrives.
- **Done:** draw it, with its summary in the status line. Reopening a finished investigation's address draws it at once, with no crawl.
- **Failed:** say why, with a **Start it again** button that fills the form with the same address and depth and puts the cursor on Trace it. It doesn't start the crawl itself, so nothing starts by surprise.
- **No answer, or a server error:** "Having trouble reaching the server. Trying again in 4 s…", backing off 2, 4, 8, then 16 s. After that it stops with the reason and a **Try again** button.
- **No such investigation:** say so; the form is right there.
- **While the tab is hidden**, a question that comes due is held back, and asked as soon as the tab is shown again (`visibilitychange`). A page left open in a background tab shouldn't ask the server once a second all day.
- **Leaving the view** (Back, the example link, a new investigation) stops it: the timer is cleared, and an answer for a view that's gone is ignored.

**Screen readers** don't hear the progress line change once a second: that would be constant noise. The line that ends it (what was found, why it failed, that it gave up) also goes to a hidden `role="status"` element, which is read out once.

A real run, as the page showed it (CNN's Hurricane Isaias live blog, depth 2):

```
0.2 s   Fetching the article… · 0 s
1.2 s   Fetched 2 of 6 pages found so far · 1 s
3.2 s   Fetched 6 of 16 pages found so far · 3 s
8.3 s   Fetched 11 of 16 pages found so far · 8 s
13.3 s  Fetched 15 of 16 pages found so far · 13 s
14.3 s  22 pages (14 reached) and 21 links. Dated from 8 Jul 2011 (marked “earliest found”) to 9 Oct 2026; 13 pages have no date.
```

| File | What it does |
|---|---|
| `address.js` | `readAddress(location.search)` says what to show: `/` the form, `/?investigation=7` that investigation, `/?demo` the made-up one, and anything else after `investigation=` a bad address. `investigationAddress(7)` is `/?investigation=7`, each investigation's own link. Ids follow the server's rule (`readInvestigationId`), written out again because the browser can't import from `src/`; a test checks they agree. |
| `apiClient.js` | `startInvestigation({ url, depth })` and `getInvestigation(id)`. Every outcome becomes `{ ok: true, status, body }` or `{ ok: false, kind, status, message }`, the message being the server's own sentence when it sent one. Each request gives up after 10 s (`AbortSignal.timeout`): `fetch` on its own waits as long as the connection stays open. |
| `polling.js` | `nextPoll(state, answer)`: after each answer, ask again in a second (queued or running), draw (done), say why (failed), or stop. |
| `messages.js` | The sentences: the progress line, what a finished crawl found, why one failed. |

**What a failed request means** decides what happens next (`kind`):

| `kind` | When | The page |
|---|---|---|
| `refused` | the server said no to this request: `400`, `413`, `415`, `503` (too many waiting) | shows the sentence; asking again won't help |
| `notFound` | `404`: no such investigation | says so and stops |
| `serverError` | `500`, `502`..., or a success that isn't JSON | asks again after 2, 4, 8, then 16 s, then stops with a Try again button |
| `unreachable` | no answer: offline, server down, or 10 s with nothing | the same |

Waiting longer after each failure ("backing off") means a server that's restarting isn't asked every second by every open page. Four retries take about half a minute. Any good answer starts the count of failures again.

**The progress line** comes from the API's `progress` ([API](#api)):

```
Waiting its turn: number 2 in line. One crawl runs at a time.
Fetching the article… · 1 s
Fetched 8 of 19 pages found so far · 14 s
Fetched 9 of 25 pages, the most it fetches (31 found so far) · 20 s
```

"Found so far" because the total grows as links turn up. Past the 25-page cap the crawl won't fetch them all, so the line says the cap instead.

**A finished crawl** gets the summary line the page already had (pages, links, the dates they cover), plus how many pages were found but not visited when the cap or the time limit cut it short, and a plain sentence when the article had no links to follow. **A failed one** says why: the server stopped part way (`interrupted`), the crawl broke on the server (`error`), or the article itself couldn't be used, with the crawler's own reason ("Response failed: 403 Forbidden").

### Running the server

`npm run serve` starts the API and the page (`src/serve.js`), at http://127.0.0.1:3000 by default, and keeps it running until Ctrl+C. It's set up with environment variables rather than command-line options, since that's how hosting services pass settings to a program (`src/server/serverConfig.js`):

| Variable | Default | |
|---|---|---|
| `PORT` | `3000` | `0` means any free port; the address it got is in the first log line |
| `HOST` | `127.0.0.1` | the address to listen on. `127.0.0.1` is this computer's own, so only programs on it can reach the server. A host needs `0.0.0.0` (every network), but on a laptop that would let anyone on the same wifi use it, and make it fetch any url |
| `CLAIMTRACE_DB` | `data/claimtrace.db` | the same database the CLI uses |

A setting that can't be used (`PORT=abc`), a database that can't be opened, or a port already in use stops it before it starts, with a sentence saying why.

[A real run with curl](#a-real-run-with-curl) shows a whole investigation through the API, with the server's log.

**Starting up**, in this order: read the settings, open the database, start listening, then mark investigations the last server left `queued` or `running` as `interrupted` (their crawls died with it). The sweep comes after listening so that a server that can't start, most often because one is already running on that port with the same database, gives up before changing anything; going first, it would mark the running server's crawls interrupted. No request can arrive in between: Node only hands over a request between pieces of work, and listening starting and the sweep are one piece.

**Log lines** go to stdout, one per request and per crawl starting or finishing, each starting with the time (`src/output/serverLog.js`). Errors go to stderr with their stack. One kind of request isn't logged (`shouldLog`): a `GET /api/investigations/7` answered `200`. The page asks for that once a second while a crawl runs, and a line for each would bury everything else; the crawl's `started` and `finished` lines still say what happened, and a `404` or `500` there is still logged.

```
2026-11-19T17:19:36.332Z  listening on http://127.0.0.1:3000 (database /Users/.../data/claimtrace.db)
2026-11-19T17:19:37.578Z  crawl 1 started: https://www.cnn.com/2026/10/09/weather/live-news/hurricane-isaias-gulf-storm
2026-11-19T17:19:37.607Z  POST /api/investigations 202 32 ms
2026-11-19T17:19:51.438Z  crawl 1 finished: done, 22 pages
2026-11-19T17:19:53.030Z  stopping (SIGINT): no new requests or crawls
2026-11-19T17:19:53.030Z  stopped
```

The crawl's `started` line comes before its `POST` line because a request is logged once it has been answered, and a crawl with nothing ahead of it starts while the answer is being made.

**Stopping.** Ctrl+C sends `SIGINT`, and a hosting service sends `SIGTERM` when it restarts or redeploys. Either one stops the runner taking crawls, stops listening, gives requests already being answered up to 3 s to finish (they take milliseconds), marks what's still `queued` or `running` as `interrupted`, closes the database and exits. It doesn't wait for the running crawl: that can take a minute and a half, and hosts kill a server a few seconds after asking it to stop. A server killed outright (`kill -9`, a crash) marks nothing on the way out; the startup sweep does it the next time.

### Background crawls

A crawl takes up to a minute and a half, far too long to keep a web request waiting. So the [API](#api) saves the investigation, answers at once with its id, and leaves the crawl to the **crawl runner** (`src/server/crawlRunner.js`), which crawls in the background while the page asks how it's going ([sequence diagram](docs/diagrams/api-sequence-diagram.svg)).

```js
const runner = createCrawlRunner({ db, onEvent })
await runner.submit({ url, depth })  // { accepted: true, id, status, queuePosition } or { accepted: false, reason }
runner.progressOf(id)                // { queuePosition, pagesFetched, pagesWaiting, maxPages, elapsedMs }, or null
await runner.idle()                  // nothing running or waiting
runner.stop()                        // for shutting down: empties the line, turns away new submits
```

- **One crawl at a time, first come first served.** The others wait in line (`queuePosition` 1 is next). Two crawls at once could both visit the same site, and the [rate limiter](#rate-limiting) isn't built for that: both would wait their second, then ask the site at the same moment. One at a time, with **one rate limiter shared by every crawl**, keeps every site's second between requests, even when one crawl starts right after another finished on the same site. Each crawl still reads robots.txt fresh. With real crawls taking 5–22 s ([Speed](#speed)), a short line is fine at this size; the way to more is a per-host lock in the rate limiter, so 2–3 crawls could share it.
- **The line has a limit**: 5 waiting crawls, not counting the running one. A submit beyond that saves nothing and is turned away with a reason (the API answers `503`). A submit claims its spot before it waits for its row to be saved, so two submits at the same moment can't both take the last one.
- **Visitors choose the url and the depth, nothing else.** Every crawl gets the same page cap and time limit (25 pages, 90 s).
- **Progress lives in memory**: the line, and how many pages the running crawl has fetched and has waiting. The crawl itself only exists in this process too, so if the server stops, nothing is lost that isn't lost anyway; the database still says `queued` or `running`, and those are marked `interrupted` when the server starts again.
- **A crawl that goes wrong never stops the line.** If the crawl throws, or saving it fails, the investigation is marked `failed` with stop reason `error`, the error is reported through `onEvent`, and the next crawl starts. Otherwise one bad crawl would leave every later one `queued` forever.
- **`stop()` is for a server shutting down.** It empties the line and turns every submit away ("The server is shutting down"), so no new crawl starts. The running crawl carries on, since `crawl()` can't be told to stop part way; the server marks what's left `interrupted` on its way out.
- **The runner prints nothing.** It reports `started`, `finished` and `error` events through `onEvent`, and the server turns them into log lines ([Running the server](#running-the-server)). A log callback that throws is ignored, for the same reason.

The tests hold a crawl part way through (a fake `getHtml` that only answers when the test says) to check the line, the progress numbers, and that two requests are never in progress at once. One test submits a crawl at each of 40 moments while the previous one is finishing, to check the loop never misses a crawl that arrives just as it's stopping.

### Checking requests

Anything a visitor sends could be anything, so `src/server/requestValidation.js` checks it before the server acts on it. Its two functions are pure (no database, network or HTTP), and each problem comes back as a sentence the API returns as `{ "error": "..." }`, for the page to show as it is.

`validateInvestigationRequest(body)` checks the JSON sent to start an investigation, and reports the first problem it finds, always in this order:

| Field | Rule | Why |
|---|---|---|
| (the body) | a JSON object | not `null`, an array, text or a number |
| `url` | text, trimmed, not empty, at most 2048 characters | a pasted url often brings a space or line break with it |
| | a full address (`new URL()` can read it) | the usual mistake, `example.com/story`, gets a message saying to start with `https://` |
| | `http://` or `https://` only | `javascript:`, `file:`, `ftp:`, `data:` and `mailto:` urls are valid urls, but not web pages to crawl, and `file:` would mean reading the server's own files |
| | no username or password (`https://user:pw@...`) | they'd be sent on to the site and saved in the database |
| `depth` | the number 1 or 2 | the text `"2"` is refused rather than converted, so a page sending the wrong type finds out straight away |
| anything else | refused, not ignored | a visitor who sends `"maxPages": 1000` learns it can't be set, instead of thinking it worked |

A good request comes back as `{ ok: true, request: { url, depth } }`, with the url in its standard form (`new URL(...).href`: lowercase scheme and host, spaces encoded), so the database always holds a well-formed url.

`readInvestigationId(text)` reads the id in `/api/investigations/<id>`. Only a plain positive whole number counts (`7`, not `07`, `7.0`, `0` or `-7`), so each investigation has exactly one address; anything else is `null`, and the server will answer `404`.

### Crawler identity

ClaimTrace doesn't pretend to be a browser. Every request identifies itself:

```
User-Agent: ClaimTraceBot/0.8.0 (+https://github.com/andrewkirkpatrick1/ClaimTrace)
```

The version comes from `package.json`, and the link from its `homepage` field (left out until that's set), so site owners can see what's visiting and where to read about it. It's also the name robots.txt rules are matched against (see [robots.txt](#robotstxt)). The trade-off is that some sites block anything that isn't a browser. Those pages are reported as failed, which is the honest result.

## Project layout

```
src/
├── cli.js                 entry point: reads articles, crawls (--depth), saves (--save), lists and shows saved investigations
├── serve.js               entry point for the web API and page (npm run serve): settings, startup sweep, log lines, stopping on Ctrl+C
├── crawl/
│   ├── crawler.js         breadth-first crawl: depth, page cap, time limit, redirects, links between pages
│   ├── scope.js           which links are out of scope (social media, pdfs, paper sites)
│   ├── robots.js          robots.txt parser and matcher (no network)
│   ├── robotsChecker.js   downloads robots.txt once per site and answers "may we fetch this?"
│   └── rateLimiter.js     waits between requests to the same host (1 s, or the site's Crawl-delay)
├── pipeline/
│   └── processPage.js     fetch -> parse -> metadata -> body -> links for one url (returns data, never throws)
├── models/
│   ├── investigation.js   one crawl: start url, depth, page cap, time limit, status, times, stats
│   ├── page.js            one page (graph node) and its fetch status
│   └── link.js            one page linking to another (graph edge)
├── fetch/
│   ├── httpClient.js      downloads a page (fetchHtml) or any text (fetchText): timeout, size cap, readable errors
│   ├── userAgent.js       the crawler's identity (ClaimTraceBot/<version>)
│   ├── htmlCache.js       dev-only cache in .cache/html (--cache)
│   └── urlToFilename.js   turns a url into a safe cache file name
├── extract/
│   ├── parseHtml.js       html string -> cheerio document
│   ├── jsonLd.js          reads schema.org JSON-LD from a page
│   ├── metadata.js        title, site, author, date
│   ├── findBody.js        article text and its container element
│   ├── findSources.js     content links with link text and context sentence
│   └── text.js            shared text helpers
├── db/
│   ├── database.js        opens the SQLite database: creates it, turns on foreign keys, checks the schema version
│   ├── schema.sql         the tables: investigations, pages, links
│   └── investigationStore.js  saves crawl results and reads them back (saveCrawl; addInvestigation, markRunning, finishCrawl, failInvestigation, markUnfinishedInterrupted for background crawls; loadCrawl, listInvestigations)
├── server/
│   ├── api.js             the web server: routes, the three API endpoints, the page's files, error answers
│   ├── httpJson.js        reads a request's JSON body safely, sends JSON answers, HttpError
│   ├── crawlRunner.js     runs crawls in the background, one at a time, and reports their progress
│   ├── requestValidation.js  checks what visitors send: the url and depth, and investigation ids
│   ├── staticFiles.js     sends the page's files from public/ and libraries from node_modules (/vendor/), keeping every path inside them
│   └── serverConfig.js    reads the server's settings (PORT, HOST, CLAIMTRACE_DB) from environment variables
├── url/
│   ├── normalizeUrl.js    one standard form per url, so the same page compares equal
│   └── resolveUrl.js      relative href -> absolute url
└── output/
    ├── consolePrinter.js  readable terminal output
    ├── jsonWriter.js      saves a crawl as a JSON file (--json)
    └── serverLog.js       the server's log lines
public/                    the graph page (plain files, no build step)
├── index.html, app.js, style.css
├── graph/graphModel.js   pages and links -> nodes and edges, the date range, the earliest found, labels (no page elements or D3)
├── graph/layout.js       where each page, arrow, axis tick, "earliest found" tag and the "date unknown" row go (D3 passed in)
├── graph/draw.js         draws a layout as SVG, zoomable and clickable, with switchable labels
├── graph/details.js      what the details panel shows, the Wayback address, and what a selection highlights
├── graph/zoom.js         which mouse and touch events zoom and pan
├── investigation/address.js    what to show for the page's address, and each investigation's own address
├── investigation/apiClient.js  the page's two API requests, every outcome as one plain object
├── investigation/polling.js    after each answer: ask again, draw, say why it failed, or stop
├── investigation/messages.js   the progress line, the summary of a finished crawl, why one failed
└── demo/fake-investigation.json  made-up investigation in the API's shape, drawn at /?demo
tests/                     node:test tests, mirroring src/ (fixtures/ holds the test pages)
docs/diagrams/             class, sequence and database diagrams (Mermaid source + SVG)
examples/articles.txt      sample articles
```

## Known limitations

- **A link is not an endorsement.** A page may link to something in order to dispute it. ClaimTrace only records that one page links to another.
- **Pages that need JavaScript** to show their content aren't supported, since only the downloaded HTML is read. ABC News's live blogs, for example, have no links in their HTML, so a crawl from one finds nothing to follow.
- **Some sites block crawlers.** ClaimTrace identifies itself honestly (see [Crawler identity](#crawler-identity)), so sites that only allow browsers return an error. Those pages are reported as failed rather than skipped silently.
- **Not every source link is caught,** and a few non-source links get through. For example, a pinned post outside a live blog's main list of posts is missed, and author bio links ("follow on Twitter") are sometimes kept.
- **The time limit isn't exact.** It's only checked between pages. A page started just before 90 s still downloads its site's robots.txt, waits for its turn and fetches, and each of those has its own limit of up to 10 s, so in the worst case a crawl ends about 30 s late.
- **One page at a time.** While the crawler waits for one site, nothing else is fetched (see [Speed](#speed)).
- **Rate limiting limits:**
  - A redirect that passes through a third host on the way isn't spaced out for that host.
  - Article mode (no `--depth`) doesn't wait between the urls you give it, or check robots.txt and scope: it only reads the pages you asked for.
- **robots.txt limits:**
  - Each redirect hop isn't checked before it's requested, only the final page after it's fetched (then nothing from it is used).
  - Percent-encoded characters aren't normalized before matching, so `/caf%C3%A9` and a pattern written `/café` don't match.
  - robots.txt is read once per crawl rather than refreshed every 24 hours, which only matters for crawls much longer than v1's.
  - Some sites (WSJ and Reuters, for example) disallow every crawler they don't list by name, so all their pages come out `blockedByRobots`, including when they're the start page.
- **Topic and section pages are followed like articles** when an article links to them (a site's "Faith & Values" page, a homepage). Their dates can be misleading: one topic page gave today's date in its `dc.date` tag. The date's source is always shown, but nothing checks whether a page is really an article.
- **Saving limits:**
  - A crawl's pages are saved once it has finished, so one stopped part way (Ctrl+C, or the server stopping) has none saved. The server's crawls are saved as `queued` or `running` as soon as they're asked for, and marked `interrupted` if the server stops first.
  - `--show` of an investigation that hasn't finished yet says so instead of printing a report.
- **Urls aren't checked for internal addresses yet.** A url that leads to `localhost`, a private network or a cloud server's internal address would be crawled like any other. This has to be fixed (Milestone 9) before ClaimTrace is public: a name can point anywhere, so it needs a DNS lookup, and tests need a way to still crawl their local server.
- **Background crawl limits:**
  - One crawl runs at a time, so a visitor may wait behind others (at most 5 in line).
  - The line and the progress are kept in memory, so a restart ends every queued and running crawl (they're marked `interrupted`, not run again).
  - Stopping the server ends the running crawl too, and none of its pages are kept: `crawl()` can't be told to stop part way and hand back what it has. Letting it take a stop signal (an `AbortSignal`) would fix that.
  - Saved investigations can't be deleted from the command line yet (the `sqlite3` tool can, and deleting an investigation removes its pages and links).
  - A `--json` file can't be loaded into the database. That was left out until it's needed, possibly for the demo investigations in Milestone 10.
  - `node:sqlite` is still marked experimental in Node 22, so Node prints a warning (hidden by the npm scripts), and its API could still change.
  - Once ClaimTrace is hosted, the database file needs a disk that's kept across restarts, which some free hosting plans don't have.
- **The out-of-scope list is short and fixed.** Other social sites (LinkedIn, Threads, Bluesky...) and paper sites other than doi.org and arXiv are still fetched like any other page.
- **Page limits:**
  - **Anyone can open any investigation.** Ids count up from 1, so `/?investigation=1`, `2`, `3`... show every crawl anyone has run. That's fine for crawls of public articles on a demo, but it should be decided before the public deploy (Milestone 9 or 10): random ids would stop the guessing.
  - The page has no list of past investigations; one is reopened from its address. (`GET /api/investigations` has the list.)
  - Screen readers hear how an investigation ended, but not the progress line as it changes (read out once a second, it would drown everything else).
  - The server's sentences about a bad url are written for the API (`"url" is empty: send the article's address`), and read a little oddly under the form.
  - Labels can overlap in a crowded graph, and arrows can cross labels (they're outlined to stay readable). Zooming in separates them. Pages can overlap too when many have nearly the same date: they share one narrow column, and the dated area has room for only about five in it. The "earliest found" tag stays clear of up to about ten pages crowded beside it, not more.
  - Labels are cut to 22 characters, so two pages can still look alike: with titles, two untitled PDFs on congress.gov differ only near the end of their addresses ("…publ94.pdf", "…publ74.pdf") and both read "congress.gov/114/plaw…". Hovering, or the panel, shows the whole address.
  - Zooming makes everything bigger, labels included, rather than spreading the pages out at the same text size.
  - Arrows can't be reached with Tab in the graph itself (only pages can); from the keyboard they're reached through the panel, where a page lists its links.
  - Below 1200 px the details panel is under the graph, so on a laptop-sized window or a phone selecting something means scrolling down to read it (a tap scrolls there; a keyboard selection moves focus there).
  - The server doesn't send a Content-Security-Policy header yet, which would tell browsers to run only the page's own scripts (Milestone 9).

## Roadmap

ClaimTrace v1 is built in ten milestones, each ending in something that can be run and checked.

| # | Milestone | Status |
|---|---|---|
| 1 | Fetch and read one page: title, date and links | ✅ Done |
| 2 | Keep only content links, with link text and sentence | ✅ Done |
| 3 | Crawl with limits: depth 2, page cap, robots.txt, rate limiting, timeouts | ✅ Done |
| 4 | Save results to a database | ✅ Done |
| 5 | API: start an investigation, get its graph as JSON | ✅ Done |
| 6 | Draw an interactive graph from sample data | ✅ Done |
| 7 | Connect front end and back end, with live progress | ✅ Done |
| 8 | Inspect panel, link context, "earliest found" marker | ✅ Done |
| 9 | Harden: clear errors for bad urls, blocked sites, empty results; tests | Planned (tests started) |
| 10 | Deploy with demo investigations | Planned |

**When v1 is done**, a user pastes an article URL, picks a depth of 1 or 2, and sees an interactive graph of the pages it links to, ordered by publication date. Clicking a page shows its title, site, date (or "unknown") and a link to its Wayback Machine history. Clicking an arrow shows the link text and the sentence around it. The oldest dated page is marked "earliest found", never "origin", because the trail only reaches pages that are still online and linked.

**Later versions** each add back one hard problem v1 sets aside:

- **v2:** typing a claim instead of a URL, checking dates against the Wayback Machine, a timeline view
- **v3:** finding pages that repeat a claim without linking to anything
- **v4:** labeling links as supporting or disputing a claim, with the evidence shown
