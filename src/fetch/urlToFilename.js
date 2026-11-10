import crypto from 'crypto'
import { normalizeUrl } from '../url/normalizeUrl.js'

/*************************************************************
urlToFilename(url)
Functionality: Turns a url into a file name for the dev cache.
  1. Normalizes the url (see normalizeUrl), so different ways of
     writing the same page get the same file
  2. Hashes the normalized url with sha256
  3. Returns the domain (dots as underscores), a dash, then the hash

  https://www.cnn.com/2026/10/09/story -> www_cnn_com-c794a8...0575.html

IN: url string
OUT: { success, filename, normalizedUrl, error }
*************************************************************/
export function urlToFilename (urlString) {
  const normalizedUrl = normalizeUrl(urlString)
  if (normalizedUrl === null) {
    return {
      success: false,
      filename: null,
      normalizedUrl: null,
      error: `Invalid URL: ${urlString}`
    }
  }

  const hash = crypto.createHash('sha256').update(normalizedUrl).digest('hex')
  const domain = new URL(normalizedUrl).hostname.replace(/\./g, '_')

  return {
    success: true,
    filename: `${domain}-${hash}.html`,
    normalizedUrl,
    error: null
  }
}
