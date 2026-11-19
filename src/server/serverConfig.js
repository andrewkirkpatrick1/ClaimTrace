import { databasePath } from '../db/database.js'
import { RATE_LIMITS } from '../crawl/rateLimiter.js'

/*************************************************************
Server settings
The server is set up with environment variables rather than command
line options, because that's how hosting services pass settings to
a program: Fly.io, Railway and Render all set PORT, for example.

  PORT                    port to listen on (default 3000; 0 = any free
                          port, which the tests use)
  HOST                    address to listen on (default 127.0.0.1)
  CLAIMTRACE_DB           the database file (default data/claimtrace.db)
  CLAIMTRACE_MIN_DELAY_MS the wait between requests to one host (default
                          1000). For the tests only, as in the CLI.

An empty variable (PORT= npm run serve) counts as not set.

Why HOST defaults to 127.0.0.1: that address is this computer's own,
so only programs on this computer can reach the server. 0.0.0.0
means every network the computer is on, which a host needs (visitors
come from outside), but on a laptop that means anyone on the same
wifi could use the server, and make it fetch any url it's given.
*************************************************************/

export const SERVER_DEFAULTS = Object.freeze({
  port: 3000,
  host: '127.0.0.1'
})

const MAX_PORT = 65535

/*************************************************************
readServerConfig(env)
Functionality: Reads the server's settings from environment
  variables, with defaults for the ones not set. Pure: it only looks
  at env, so the tests can pass any values.

IN:  env - the environment variables (default process.env)
OUT: { ok: true, config: { port, host, dbPath, minDelayMs } }
     { ok: false, error } - error is a sentence saying which variable
       is wrong and what it should be
*************************************************************/
export function readServerConfig (env = process.env) {
  const port = readWholeNumber(env, 'PORT', SERVER_DEFAULTS.port, MAX_PORT)
  if (port.error) return { ok: false, error: port.error }

  const minDelayMs = readWholeNumber(env, 'CLAIMTRACE_MIN_DELAY_MS', RATE_LIMITS.minDelayMs)
  if (minDelayMs.error) return { ok: false, error: minDelayMs.error }

  const host = given(env.HOST) ? env.HOST.trim() : SERVER_DEFAULTS.host

  return { ok: true, config: { port: port.value, host, dbPath: databasePath(env), minDelayMs: minDelayMs.value } }
}

// Set and not just spaces
function given (text) {
  return text !== undefined && text.trim() !== ''
}

// { value } for a whole number from 0 to max (or the default if not set), { error } otherwise.
// With no max, any size is fine (number > undefined is false)
function readWholeNumber (env, name, defaultValue, max) {
  const text = env[name]
  if (!given(text)) return { value: defaultValue }

  const number = Number(text.trim())
  if (!/^\d+$/.test(text.trim()) || number > max) {
    const range = max === undefined ? '0 or more' : `from 0 to ${max}`
    return { error: `${name} must be a whole number ${range}, got "${text}"` }
  }
  return { value: number }
}
