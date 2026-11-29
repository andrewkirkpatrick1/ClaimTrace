/*************************************************************
Page addresses
What the page should show, read from its address, and the address
for an investigation, so every investigation has a link of its own
that reopens it without crawling again:

  /                    the form, to start an investigation
  /?investigation=7    investigation 7: drawn at once if it's
                       finished, followed until it is if not
  /?demo               the made-up investigation in public/demo/

The investigation's id goes in the query string (?investigation=7)
rather than the path (/investigations/7) because the server sends
public/index.html for / whatever the query says. A path of its own
would need a server route sending index.html for every
/investigations/<id> too.

Pure functions: they take the address's text and return data, so
the tests can run them without a browser.
*************************************************************/

export const INVESTIGATION_PARAM = 'investigation'
export const DEMO_PARAM = 'demo'
export const DEMO_ADDRESS = `/?${DEMO_PARAM}`

/*************************************************************
readAddress(search)
Functionality: What the page should show for its query string.
  An investigation id wins over ?demo if an address has both.

IN:  search - the address's query string, as location.search gives
              it: '' or '?investigation=7'
OUT: { view: 'form' }
     { view: 'demo' }
     { view: 'investigation', id }  - id a number
     { view: 'badAddress', text }   - ?investigation= with something
                                      that can't be an id; text is
                                      what it said, to show
*************************************************************/
export function readAddress (search) {
  const params = new URLSearchParams(search)
  if (params.has(INVESTIGATION_PARAM)) {
    const text = params.get(INVESTIGATION_PARAM)
    const id = readId(text)
    return id === null ? { view: 'badAddress', text } : { view: 'investigation', id }
  }
  if (params.has(DEMO_PARAM)) return { view: 'demo' }
  return { view: 'form' }
}

/*************************************************************
investigationAddress(id)
Functionality: The page's address for one investigation.
OUT: '/?investigation=7'
*************************************************************/
export function investigationAddress (id) {
  return `/?${INVESTIGATION_PARAM}=${id}`
}

/*************************************************************
readId(text)
The same rule as readInvestigationId in src/server/requestValidation.js:
1, 2, 3... with no sign, spaces or leading zero, and small enough
for JavaScript to hold exactly. The browser can't import from src/
(only public/ is sent), so it's written out again here, and a test
checks the two agree. Anything else would only get a 404 from the
server, so the page says so without asking.
*************************************************************/
function readId (text) {
  if (!/^[1-9]\d*$/.test(text)) return null
  const id = Number(text)
  return Number.isSafeInteger(id) ? id : null
}
