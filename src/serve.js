import { readServerConfig } from './server/serverConfig.js'
import { createApiServer } from './server/api.js'
import { createCrawlRunner } from './server/crawlRunner.js'
import { createRateLimiter } from './crawl/rateLimiter.js'
import { openDatabase, closeDatabase } from './db/database.js'
import { markUnfinishedInterrupted } from './db/investigationStore.js'
import { logServerEvent, shouldLog } from './output/serverLog.js'

/*************************************************************
serve.js
Starts ClaimTrace's web API (npm run serve) and keeps it running
until it's told to stop. Where cli.js does one job and exits, this
stays up and answers requests, with crawls running in the background.

Starting up, in this order:
  1. read the settings (PORT, HOST, CLAIMTRACE_DB: see serverConfig.js)
  2. open the database
  3. make the crawl runner and the API server, and start listening
  4. mark investigations left queued or running by the last server
     as interrupted: their crawls died with it, and will never finish
  5. print "listening on http://...": from here it answers requests

Step 4 comes after listening rather than before, so that a server
that can't start (most often: one is already running on that port,
using the same database) gives up before changing anything. If it
went first, it would mark the running server's crawls interrupted.
No request can come in between 3 and 4: Node hands over requests
only between pieces of work, and listening starting and the sweep
are one piece, with no await that waits for anything in between.

Stopping: Ctrl+C sends SIGINT, and a hosting service sends SIGTERM
(when it restarts or redeploys the server). Either one:
  1. stops the crawl runner taking crawls, and empties its line
  2. stops listening, and lets requests already being answered finish
     (up to 3 s: they take milliseconds)
  3. marks what's still queued or running as interrupted
  4. closes the database and exits
It doesn't wait for the running crawl: that can take a minute and a
half, and hosts kill a server a few seconds after asking it to stop.
If the server is killed outright instead (kill -9, a crash, the power
going), nothing is marked on the way out; startup step 4 does it the
next time the server starts.
*************************************************************/

// How long requests already being answered get to finish when the server stops
const SHUTDOWN_GRACE_MS = 3000

async function main () {
  const settings = readServerConfig()
  if (!settings.ok) return fail(settings.error)
  const { port, host, dbPath, minDelayMs } = settings.config

  let db
  try {
    db = await openDatabase(dbPath)
  } catch (error) {
    return fail(`Couldn't open the database ${dbPath}: ${error.message}`)
  }

  // Once the database is closed on the way out, the running crawl can only fail to
  // save (it's marked interrupted already), so what it reports then isn't logged
  // (shouldLog leaves out the page's once-a-second progress checks)
  let closed = false
  const log = event => {
    if (!closed && shouldLog(event)) logServerEvent(event)
  }

  const runner = createCrawlRunner({ db, crawlOptions: { rateLimiter: createRateLimiter({ minDelayMs }) }, onEvent: log })
  const server = createApiServer({ db, runner, onEvent: log })

  try {
    await listen(server, port, host)
  } catch (error) {
    await closeDatabase(db)
    return fail(describeListenError(error, port, host))
  }

  const swept = await markUnfinishedInterrupted(db)
  if (swept > 0) log({ type: 'swept', count: swept })
  log({ type: 'listening', url: addressOf(server), dbPath })

  let stopping = false
  async function stop (signal) {
    if (stopping) return // a second Ctrl+C while stopping changes nothing
    stopping = true
    log({ type: 'stopping', signal })

    try {
      runner.stop()
      await closeServer(server, SHUTDOWN_GRACE_MS)
      const interrupted = await markUnfinishedInterrupted(db)
      log({ type: 'stopped', interrupted })
      closed = true
      await closeDatabase(db)
      exitOnceWritten(0)
    } catch (error) {
      logServerEvent({ type: 'error', error })
      exitOnceWritten(1)
    }
  }
  process.on('SIGINT', () => stop('SIGINT'))
  process.on('SIGTERM', () => stop('SIGTERM'))
}

// Prints an error and makes the server exit with 1. Callers return straight after.
function fail (message) {
  console.error(message)
  process.exitCode = 1
}

// Starts the server listening; resolves once it is, rejects if it can't
function listen (server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

// The address the server really listens on: with PORT=0, the port it was given
function addressOf (server) {
  const { address, port } = server.address()
  // An IPv6 address has colons of its own, so a url puts it in brackets: http://[::1]:3000
  return `http://${address.includes(':') ? `[${address}]` : address}:${port}`
}

// What to tell the person starting the server when it can't listen
function describeListenError (error, port, host) {
  switch (error.code) {
    case 'EADDRINUSE':
      return `Port ${port} is already in use on ${host}. Is ClaimTrace already running? Stop it, or set PORT to another number.`
    case 'EACCES':
      return `Not allowed to listen on port ${port}: ports below 1024 need special permission, so set PORT to 1024 or above.`
    case 'EADDRNOTAVAIL':
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Can't listen on HOST ${host}: it isn't an address of this computer.`
    default:
      return `Couldn't start the server on ${host} port ${port}: ${error.message}`
  }
}

// Stops listening, and resolves once every open connection has closed. Idle
// ones (a browser keeps its connection open for the next request) are closed
// at once; ones in the middle of a request get graceMs to finish it, then
// they're closed too.
function closeServer (server, graceMs) {
  return new Promise(resolve => {
    const timer = setTimeout(() => server.closeAllConnections(), graceMs)
    server.close(() => {
      clearTimeout(timer)
      resolve()
    })
    server.closeIdleConnections()
  })
}

// process.exit ends the process at once, even with the running crawl still going
// (nothing else would end it). Output to a pipe can still be on its way, so this
// waits until everything written so far has gone, then exits.
function exitOnceWritten (code) {
  process.stdout.write('', () => process.exit(code))
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
