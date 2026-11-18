import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

/*************************************************************
Database
Opens the SQLite database where investigations are saved. SQLite
keeps the whole database in one file, read and written directly by
this program: there's no database server to run.

Only code in src/db/ uses the database handle and writes SQL. The
rest of ClaimTrace calls functions from here, and they're all async
even though node:sqlite isn't, so moving to a database server like
Postgres later would only change src/db/.

The tables are in schema.sql. The database remembers which version
of the schema it has in PRAGMA user_version (a number SQLite stores
in the file for the program to use, 0 in a new database).
*************************************************************/

// Bump this, and add a way to update older databases, when schema.sql changes
export const SCHEMA_VERSION = 1

const SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'schema.sql')

// How long a write waits for another connection's write to finish (see openDatabase)
export const BUSY_TIMEOUT_MS = 5000

// Opens a database that only exists in memory, gone when it's closed (for tests)
export const IN_MEMORY = ':memory:'

// data/claimtrace.db in the project root, no matter where node is run from (git-ignored)
export const DEFAULT_DATABASE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'claimtrace.db')

/*************************************************************
databasePath(env)
Functionality: Where the database file is: the CLAIMTRACE_DB
  environment variable if it's set (the tests point it at a
  temporary folder), otherwise DEFAULT_DATABASE_PATH. Every entry
  point (the CLI now, the server in Milestone 5) asks this, so they
  all use the same file.

IN:  env - environment variables (default process.env)
OUT: path of the database file
*************************************************************/
export function databasePath (env = process.env) {
  // || rather than ??, so CLAIMTRACE_DB set to an empty string also means "the default"
  return env.CLAIMTRACE_DB || DEFAULT_DATABASE_PATH
}

/*************************************************************
openDatabase(filePath, { schemaFile })
Functionality: Opens the database file, creating it (and its folder)
  if it isn't there yet.
  1. Creates the folder, since SQLite creates the file but not the
     folders above it
  2. Turns on foreign keys for this connection, and makes a write
     wait its turn when another connection is writing
  3. Checks the schema version:
       0              - a new database: creates the tables
       SCHEMA_VERSION - already set up, nothing to do
       anything else  - made by a different version of ClaimTrace:
                        refuses to open it rather than guess

IN:  filePath   - path of the database file, or IN_MEMORY
     schemaFile - the schema to create (default schema.sql; tests
                  pass a broken one)
OUT: the database handle (a node:sqlite DatabaseSync), for src/db/
     functions. Throws if the file can't be opened or the version
     doesn't match.
*************************************************************/
export async function openDatabase (filePath, { schemaFile = SCHEMA_FILE } = {}) {
  if (filePath !== IN_MEMORY) await fs.mkdir(path.dirname(filePath), { recursive: true })
  const schema = await fs.readFile(schemaFile, 'utf-8')

  // SQLite starts every connection with foreign keys OFF, and only checks
  // REFERENCES rules when a connection turns them on. node:sqlite turns them
  // on by itself unless told not to; we tell it not to and turn them on with
  // the PRAGMA, the standard SQLite way, so the rule is in SQL and works the
  // same with any driver (and the tests prove this line is what does it).
  const db = new DatabaseSync(filePath, { enableForeignKeyConstraints: false })

  try {
    db.exec('PRAGMA foreign_keys = ON')

    // SQLite lets one connection write at a time. Without this, a second one
    // (say, the CLI's --save while the server is saving a crawl) fails at once
    // with "database is locked"; with it, it waits up to 5 s for its turn.
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)

    const { user_version: version } = db.prepare('PRAGMA user_version').get()
    if (version === 0) {
      createTables(db, schema)
    } else if (version !== SCHEMA_VERSION) {
      throw new Error(`This database uses schema version ${version}, ` +
        `but this version of ClaimTrace expects version ${SCHEMA_VERSION}. Use a different database file.`)
    }
  } catch (error) {
    db.close() // don't leave the file open when the caller never gets the handle
    throw error
  }

  return db
}

/*************************************************************
closeDatabase(db)
Functionality: Closes the database. Everything saved is already in
  the file; this just lets go of it.
*************************************************************/
export async function closeDatabase (db) {
  db.close()
}

/*************************************************************
inTransaction(db, work)
Functionality: Runs work() as one transaction: everything it writes
  is kept together (COMMIT), or, if it throws, none of it is
  (ROLLBACK) and the error is passed on. Used by src/db/ only.

  work must be synchronous, with no await inside. While it paused,
  other code could run SQL on the same connection, and that SQL would
  become part of this transaction. An async work (one that returns a
  promise) is refused and rolled back.

IN:  db   - database handle from openDatabase
     work - function that writes to db
OUT: whatever work returns
*************************************************************/
export function inTransaction (db, work) {
  db.exec('BEGIN')
  try {
    const result = work()
    if (result instanceof Promise) throw new TypeError('inTransaction: work must be synchronous (no async or await)')
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// Creates the tables and records the version in one transaction: if any
// statement fails, nothing is kept and the version stays 0, so the next
// open tries again from the start instead of finding half a schema.
function createTables (db, schema) {
  inTransaction(db, () => {
    db.exec(schema)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`) // PRAGMA can't take ? parameters; this is our own number
  })
}
