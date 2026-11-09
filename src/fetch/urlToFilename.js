/******************************************************************************
  Functionality: 
  Turns a url into a filename.

  How it works:
  1. Normilizes the string.
    * Removes query parameter reordering (ex. ?foo=bar&baz=qux).
    * Removes trailing slashes.
    * Converts domain and protocal to lowercase.
    * Removed fragments (ex. #comments).
  2. Converts normalized url to a hash using built in node.js methods.
  3. Returns filename with leading domain name then hash code.
*******************************************************************************/

import crypto from 'crypto'

export function urlToFilename (urlString) {
  try {
    const url = new URL(urlString);

    url.protocol = url.protocol.toLowerCase();
    url.hostname = url.hostname.toLowerCase();
    url.hash = '';

    url.searchParams.sort();

    if(url.pathname.length > 1 && url.pathname.endsWith('/')) {
      url.pathname = url.pathname.slice(0, -1);
    }

    const normalizedUrl = url.toString();

    const hash = crypto.createHash('sha256').update(normalizedUrl).digest('hex');
    const domain = url.hostname.replace(/\./g, '_');

    const filename = `${domain}-${hash}.html`;

    return  {
      success: true,
      filename: filename,
      normalizedUrl: normalizedUrl,
      error: null
    };
  } catch (error) {
    return {
      success: false,
      filename: null,
      normalizedUrl: null,
      error: `Invalid URL: ${error.message}`
    };
  }
}
