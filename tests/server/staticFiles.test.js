import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { resolvePublicFile, isInsideFolder, contentTypeOf, VENDOR_FILES } from '../../src/server/staticFiles.js'

// Pure checks on the text of a path: nothing here opens a file.
// tests/server/staticRoutes.test.js sends real requests.

const PUBLIC = path.resolve('/srv/claimtrace/public')
const inPublic = (...parts) => path.join(PUBLIC, ...parts)

test('a path names the file at the same place in public/, and a folder means its index.html', () => {
  assert.equal(resolvePublicFile('/app.js', PUBLIC), inPublic('app.js'))
  assert.equal(resolvePublicFile('/graph/draw.js', PUBLIC), inPublic('graph', 'draw.js'))
  assert.equal(resolvePublicFile('/', PUBLIC), inPublic('index.html'))
  assert.equal(resolvePublicFile('/graph/', PUBLIC), inPublic('graph', 'index.html'))
  assert.equal(resolvePublicFile('/graph//draw.js', PUBLIC), inPublic('graph', 'draw.js'), 'an empty part is ignored')
})

test('a path is percent-decoded before it names a file', () => {
  assert.equal(resolvePublicFile('/with%20space.js', PUBLIC), inPublic('with space.js'))
  assert.equal(resolvePublicFile('/caf%C3%A9.js', PUBLIC), inPublic('café.js'))
})

test('no path can name a file outside public/, however the folder above is written', () => {
  const attempts = [
    '/../package.json',
    '/graph/../../package.json',
    '/graph/../app.js', // stays inside, but .. is refused wherever it is
    '/%2e%2e/package.json', // %2e is .
    '/%2E%2E/package.json',
    '/..%2fpackage.json', // %2f is /
    '/graph/..%2f..%2fdata/claimtrace.db',
    '/..%5cpackage.json', // %5c is \, a folder separator on Windows
    '/..\\package.json'
  ]
  for (const attempt of attempts) {
    assert.equal(resolvePublicFile(attempt, PUBLIC), null, attempt)
  }
})

test('hidden files and folders (a part starting with a dot) are never named', () => {
  assert.equal(resolvePublicFile('/.DS_Store', PUBLIC), null)
  assert.equal(resolvePublicFile('/.git/config', PUBLIC), null)
  assert.equal(resolvePublicFile('/graph/.draft.js', PUBLIC), null)
  assert.equal(resolvePublicFile('/%2Eenv', PUBLIC), null)
  // A backslash separates folders too (on Windows), so .draft.js is its own part here
  assert.equal(resolvePublicFile('/graph%5c.draft.js', PUBLIC), null)
})

test('a NUL byte or text that can\'t be percent-decoded names nothing', () => {
  assert.equal(resolvePublicFile('/app.js%00.png', PUBLIC), null)
  assert.equal(resolvePublicFile('/100%.js', PUBLIC), null)
  assert.equal(resolvePublicFile('/%E0%A4%A.js', PUBLIC), null) // a broken UTF-8 sequence
})

test('isInsideFolder compares whole folder names, not just the start of the text', () => {
  assert.equal(isInsideFolder(PUBLIC, inPublic('app.js')), true)
  assert.equal(isInsideFolder(PUBLIC, inPublic('graph', 'draw.js')), true)
  assert.equal(isInsideFolder(PUBLIC, PUBLIC + '-old/app.js'), false, 'public-old is a different folder')
  assert.equal(isInsideFolder(PUBLIC, path.dirname(PUBLIC) + '/package.json'), false)
  assert.equal(isInsideFolder(PUBLIC, PUBLIC), false, 'the folder itself isn\'t a file in it')
  assert.equal(isInsideFolder(PUBLIC, inPublic('graph', '..', '..', 'x.js')), false, '.. is worked out first')
})

test('only known file types are sent, each with its Content-Type; the extension\'s case doesn\'t matter', () => {
  assert.equal(contentTypeOf('/x/index.html'), 'text/html; charset=utf-8')
  assert.equal(contentTypeOf('/x/app.js'), 'text/javascript; charset=utf-8')
  assert.equal(contentTypeOf('/x/APP.JS'), 'text/javascript; charset=utf-8')
  assert.equal(contentTypeOf('/x/style.css'), 'text/css; charset=utf-8')
  assert.equal(contentTypeOf('/x/demo.json'), 'application/json; charset=utf-8')
  assert.equal(contentTypeOf('/x/logo.svg'), 'image/svg+xml')
  assert.equal(contentTypeOf('/x/notes.txt'), null)
  assert.equal(contentTypeOf('/x/app.js.bak'), null)
  assert.equal(contentTypeOf('/x/graph'), null)
})

test('every vendor file is installed (npm install has been run)', () => {
  for (const [name, file] of Object.entries(VENDOR_FILES)) {
    assert.ok(fs.existsSync(file), `${name}: ${file} is missing`)
  }
})
