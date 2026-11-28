import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HttpError } from './httpJson.js'

/*************************************************************
Static files
The graph page is plain files (HTML, JavaScript, CSS) sent exactly as
they are on disk, from the same server as the API. One server for
both means the page's requests to /api/... go to the address the page
came from, so the browser needs no CORS permission to make them.

Two places files come from:
  public/            the page's own files, each at its own path:
                     public/index.html is /index.html (and /),
                     public/graph/draw.js is /graph/draw.js
  /vendor/<name>     libraries installed with npm, one listed file
                     each (VENDOR_FILES), so a library's version is
                     the one in package-lock.json and the page never
                     asks a CDN. Nothing else in node_modules is
                     reachable.

The path comes from the visitor, so it's checked before any file is
opened (resolvePublicFile): a request like /../package.json or
/..%2f..%2fdata/claimtrace.db must never reach a file outside
public/. Anything that isn't a plain file in public/ with a known
type is a 404, the same answer as a file that isn't there, so the
answer never says what's on the server's disk.
*************************************************************/

const PROJECT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const PUBLIC_DIR = path.join(PROJECT_DIR, 'public')

// /vendor/<name> -> the file in node_modules. A library is added here, by name, when the page needs it.
export const VENDOR_FILES = Object.freeze({
  'd3.min.js': path.join(PROJECT_DIR, 'node_modules', 'd3', 'dist', 'd3.min.js')
})

// The only file types sent, by extension. A file of any other type is a 404,
// so a stray file in public/ (a backup, an editor's temp file) is never sent.
// charset=utf-8 on text types: without it a browser may guess the encoding.
export const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
})

/*************************************************************
resolvePublicFile(urlPath, publicDir)
Functionality: Turns the path of a request into the file in publicDir
  it names, or null when it can't name one there. Pure: it only works
  on the text, and opens nothing.

  1. Percent-decodes it (%20 -> space), since files are named in
     plain text. Text that can't be decoded (a lone %) is null.
  2. Refuses a NUL byte (%00): file functions would cut the name
     there, so the file opened wouldn't be the one checked.
  3. Refuses any part starting with a dot. That covers .. (the folder
     above) and hidden files like .DS_Store, which aren't meant to be
     sent.
  4. A path ending in / means that folder's index.html (/ is the page).
  5. Joins it to publicDir and checks the result is still inside it.
     After step 3 nothing should get out; this check is the one that
     doesn't depend on step 3 being right, and it compares whole folder
     names, so public-old/ doesn't count as inside public/.

IN:  urlPath   - the request's path, without its query string ("/graph/draw.js")
     publicDir - absolute path of the folder files are sent from
OUT: absolute path of the file, or null
*************************************************************/
export function resolvePublicFile (urlPath, publicDir) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null

  // Split on both slashes: on Windows a backslash also separates folders
  const parts = decoded.split(/[/\\]/).filter(part => part !== '')
  if (parts.some(part => part.startsWith('.'))) return null
  if (decoded.endsWith('/')) parts.push('index.html')

  const file = path.resolve(publicDir, ...parts)
  return isInsideFolder(publicDir, file) ? file : null
}

/*************************************************************
isInsideFolder(folder, file)
Functionality: Whether file is somewhere inside folder (not the folder
  itself). Compares whole folder names: /srv/public-old/x.js is not
  inside /srv/public, though its text starts the same way.
*************************************************************/
export function isInsideFolder (folder, file) {
  return path.resolve(file).startsWith(path.resolve(folder) + path.sep)
}

/*************************************************************
contentTypeOf(file)
Functionality: The Content-Type to send a file with, from its
  extension (any case), or null for a type that isn't sent.
*************************************************************/
export function contentTypeOf (file) {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? null
}

/*************************************************************
readStaticFile(file)
Functionality: Reads a file to send, as the answer a route returns:
  { status: 200, bytes, headers }. The headers:
    Content-Type             - from contentTypeOf
    Cache-Control: no-cache  - the browser may keep a copy, but must
                               ask again before using it, so a changed
                               file is never stale
    X-Content-Type-Options: nosniff - as for the API's JSON
  Throws a 404 HttpError for a file of a type that isn't sent, a file
  that isn't there, and a folder. Any other failure (a file that can't
  be read) is thrown as it is, for the server to answer with a 500.

IN:  file    - absolute path, already checked (resolvePublicFile or VENDOR_FILES)
     urlPath - the path asked for, for the 404's sentence
OUT: Promise of { status, bytes, headers }
*************************************************************/
export async function readStaticFile (file, urlPath) {
  const contentType = contentTypeOf(file)
  if (!contentType) throw notFound(urlPath)

  let bytes
  try {
    bytes = await fs.readFile(file)
  } catch (error) {
    // ENOENT: not there. EISDIR: a folder. ENOTDIR: a part of the path is a file (/index.html/x.js)
    if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) throw notFound(urlPath)
    throw error
  }

  return {
    status: 200,
    bytes,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    }
  }
}

/*************************************************************
sendBytes(res, status, bytes, headers)
Functionality: Sends bytes as they are, with Content-Length and the
  headers given. sendJson's counterpart for files.
*************************************************************/
export function sendBytes (res, status, bytes, headers = {}) {
  res.writeHead(status, { ...headers, 'Content-Length': bytes.length })
  res.end(bytes)
}

export function notFound (urlPath) {
  return new HttpError(404, `There's nothing at ${urlPath}`)
}
