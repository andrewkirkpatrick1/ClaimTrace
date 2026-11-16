import fs from 'fs/promises'

/*************************************************************
JSON output
Saves a crawl as a JSON file, in exactly the shape crawl() returns:

  {
    "investigation": { startUrl, maxDepth, maxPages, status, ... },
    "pages": [ { url, fetchStatus, title, date, ... }, ... ],
    "links": [ { source, target, linkText, ... }, ... ]
  }

The database (src/db/) stores and reads back the same shape, and
the API in Milestone 5 will return it. A link's source and target are
page urls: a url appears only once in a crawl, so it identifies the page.
*************************************************************/

/*************************************************************
crawlToJson({ investigation, pages, links })
Functionality: Turns a crawl result into JSON text. Indented by 2
  spaces so it can be read and compared by eye, with a newline at the
  end like any text file. Only the three parts are written, so
  anything else added to the result later doesn't end up in the file
  by accident.

IN:  crawl result from crawl()
OUT: JSON text
*************************************************************/
export function crawlToJson ({ investigation, pages, links }) {
  return JSON.stringify({ investigation, pages, links }, null, 2) + '\n'
}

/*************************************************************
writeCrawlJson(filePath, result)
Functionality: Writes crawlToJson(result) to filePath, replacing the
  file if it's already there. Throws if it can't be written (missing
  folder, no permission); the CLI turns that into a message.
*************************************************************/
export async function writeCrawlJson (filePath, result) {
  await fs.writeFile(filePath, crawlToJson(result))
}
