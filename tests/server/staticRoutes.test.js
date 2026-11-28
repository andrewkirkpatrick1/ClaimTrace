import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiServer } from '../../src/server/api.js'
import { PUBLIC_DIR, VENDOR_FILES } from '../../src/server/staticFiles.js'

// The page's files, sent by the same server as the API. These use a public/
// folder of their own in a temp folder, with a secret file next to it that no
// request may ever reach. The static routes need no database or crawl runner.

const SECRET = 'SECRET: this file is outside public/'
let tempDir
let publicDir
let vendorFiles

before(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimtrace-static-test-'))
  publicDir = path.join(tempDir, 'public')
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  write(path.join(publicDir, 'index.html'), '<!doctype html><title>Test page</title>')
  write(path.join(publicDir, 'app.js'), 'console.log("app")\n')
  write(path.join(publicDir, 'style.css'), 'body { margin: 0 }\n')
  write(path.join(publicDir, 'graph', 'draw.js'), 'export function draw () {}\n')
  write(path.join(publicDir, 'graph', 'index.html'), '<!doctype html><title>Graph folder</title>')
  write(path.join(publicDir, 'with space.js'), '// a space in the name\n')
  write(path.join(publicDir, 'apiary.js'), '// starts with "api" but isn\'t under /api/\n')
  write(path.join(publicDir, '.hidden.js'), SECRET)
  write(path.join(publicDir, 'notes.txt'), SECRET)
  fs.mkdirSync(path.join(publicDir, 'folder.js')) // a folder with a file's name
  // Files at paths the page's route must leave alone: /api/ and /vendor/ belong to other routes
  write(path.join(publicDir, 'api', 'app.js'), SECRET)
  write(path.join(publicDir, 'vendor', 'nested', 'lib.js'), SECRET)
  write(path.join(tempDir, 'outside.js'), SECRET)
  write(path.join(tempDir, 'public-old', 'app.js'), SECRET)
  write(path.join(tempDir, 'vendor', 'lib.js'), 'window.lib = {}\n')
  vendorFiles = {
    'lib.js': path.join(tempDir, 'vendor', 'lib.js'),
    'gone.js': path.join(tempDir, 'vendor', 'gone.js') // listed, but not installed
  }
})

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

/*************************************************************
startStatic(t, options)
Starts the real server on a free port with the test's public/ and
vendor files (options can replace them), closed when the test ends.
OUT: { port, url(path), events }
*************************************************************/
async function startStatic (t, options = {}) {
  const events = []
  const server = createApiServer({ db: null, runner: null, onEvent: event => events.push(event), publicDir, vendorFiles, ...options })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const { port } = server.address()
  return { port, url: urlPath => `http://127.0.0.1:${port}${urlPath}`, events }
}

// GET with the path sent exactly as written. fetch() would tidy it first
// (/a/../b becomes /b, %2e%2e becomes ..), and an attacker's request isn't tidied.
function rawGet (port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end()
  })
}

test('/ is the page: index.html, as HTML the browser must check again before reusing', async t => {
  const site = await startStatic(t)
  const response = await fetch(site.url('/'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'no-cache')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  const text = await response.text()
  assert.equal(text, '<!doctype html><title>Test page</title>')
  assert.equal(response.headers.get('content-length'), String(Buffer.byteLength(text)))
})

test('each file in public/ is sent at its own path, with its type, exactly as it is on disk', async t => {
  const site = await startStatic(t)
  const expected = [
    ['/index.html', 'index.html', 'text/html; charset=utf-8'],
    ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
    ['/style.css', 'style.css', 'text/css; charset=utf-8'],
    ['/graph/draw.js', 'graph/draw.js', 'text/javascript; charset=utf-8'],
    ['/graph/', 'graph/index.html', 'text/html; charset=utf-8'],
    ['/with%20space.js', 'with space.js', 'text/javascript; charset=utf-8'],
    ['/app.js?v=2', 'app.js', 'text/javascript; charset=utf-8'],
    ['/apiary.js', 'apiary.js', 'text/javascript; charset=utf-8']
  ]
  for (const [urlPath, file, type] of expected) {
    const response = await fetch(site.url(urlPath))
    assert.equal(response.status, 200, urlPath)
    assert.equal(response.headers.get('content-type'), type, urlPath)
    assert.equal(await response.text(), fs.readFileSync(path.join(publicDir, file), 'utf8'), urlPath)
  }
})

test('a file that isn\'t there, a folder, a hidden file or a type that isn\'t sent is a JSON 404', async t => {
  const site = await startStatic(t)
  for (const urlPath of ['/missing.js', '/folder.js', '/index.html/app.js', '/graph', '/.hidden.js', '/notes.txt']) {
    const response = await fetch(site.url(urlPath))
    assert.equal(response.status, 404, urlPath)
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8', urlPath)
    assert.deepEqual(await response.json(), { error: `There's nothing at ${urlPath}` }, urlPath)
  }
})

test('no request reaches a file outside public/, however the path is written', async t => {
  const site = await startStatic(t)
  const attempts = [
    '/../outside.js',
    '/graph/../../outside.js',
    '/%2e%2e/outside.js',
    '/..%2foutside.js',
    '/graph/..%2f..%2foutside.js',
    '/..%5coutside.js',
    '/../public-old/app.js',
    '/%2e%2e/public-old/app.js',
    '/app.js%00.png',
    '/%E0%A4%A.js'
  ]
  for (const attempt of attempts) {
    const response = await rawGet(site.port, attempt)
    assert.equal(response.status, 404, attempt)
    assert.ok(!response.text.includes('SECRET'), `${attempt} sent the secret file`)
  }
})

test('/vendor/<name> sends a listed library file, and nothing else from node_modules', async t => {
  const site = await startStatic(t)
  const response = await fetch(site.url('/vendor/lib.js'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8')
  assert.equal(await response.text(), 'window.lib = {}\n')

  // Not listed, listed but not installed, names every object has, and the folder itself
  for (const urlPath of ['/vendor/other.js', '/vendor/gone.js', '/vendor/constructor', '/vendor/__proto__', '/vendor/', '/vendor/../outside.js', '/vendor/nested/lib.js']) {
    const answer = await rawGet(site.port, urlPath)
    assert.equal(answer.status, 404, urlPath)
    assert.ok(!answer.text.includes('SECRET'), urlPath)
  }
})

test('the real page: index.html and every file it loads are sent, D3 included', async t => {
  const site = await startStatic(t, { publicDir: PUBLIC_DIR, vendorFiles: VENDOR_FILES })
  const page = await fetch(site.url('/'))
  assert.equal(page.status, 200)
  const html = await page.text()

  const loaded = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1])
  assert.ok(loaded.includes('/vendor/d3.min.js'), 'the page loads D3')
  for (const urlPath of loaded) {
    const response = await fetch(site.url(urlPath))
    assert.equal(response.status, 200, urlPath)
  }

  const d3 = await fetch(site.url('/vendor/d3.min.js'))
  assert.equal(await d3.text(), fs.readFileSync(VENDOR_FILES['d3.min.js'], 'utf8'))
})

test('the page\'s paths only take GET: other methods are a 405 that says so', async t => {
  const site = await startStatic(t)
  for (const [method, urlPath] of [['POST', '/'], ['PUT', '/app.js'], ['DELETE', '/vendor/lib.js']]) {
    const response = await fetch(site.url(urlPath), { method })
    assert.equal(response.status, 405, `${method} ${urlPath}`)
    assert.equal(response.headers.get('allow'), 'GET', `${method} ${urlPath}`)
  }
})

test('paths under /api/ are never looked for in public/: a wrong one is the API\'s 404', async t => {
  const site = await startStatic(t)
  for (const urlPath of ['/api', '/api/', '/api/app.js', '/api/investigations/7/extra']) {
    const response = await fetch(site.url(urlPath))
    assert.equal(response.status, 404, urlPath)
    assert.deepEqual(await response.json(), { error: `There's nothing at ${urlPath}` }, urlPath)
  }
  // No route at all, so another method is a 404 too, not a 405 offering GET
  const posted = await fetch(site.url('/api'), { method: 'POST' })
  assert.equal(posted.status, 404)
})

test('a file that can\'t be read is a 500 that shows nothing, with the real error reported', { skip: process.getuid?.() === 0 && 'root can read any file' }, async t => {
  const locked = path.join(publicDir, 'locked.js')
  fs.writeFileSync(locked, SECRET)
  fs.chmodSync(locked, 0o000)
  t.after(() => fs.rmSync(locked, { force: true }))

  const site = await startStatic(t)
  const response = await fetch(site.url('/locked.js'))
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { error: 'Something went wrong on the server.' })
  const reported = site.events.find(event => event.type === 'error')
  assert.equal(reported?.error.code, 'EACCES')
})

test('file requests are reported to onEvent like API requests', async t => {
  const site = await startStatic(t)
  await (await fetch(site.url('/app.js'))).text()
  await (await fetch(site.url('/missing.js'))).text()
  const requests = site.events.filter(event => event.type === 'request')
  assert.deepEqual(requests.map(({ method, path: urlPath, status }) => ({ method, path: urlPath, status })), [
    { method: 'GET', path: '/app.js', status: 200 },
    { method: 'GET', path: '/missing.js', status: 404 }
  ])
})
