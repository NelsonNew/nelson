// better-sqlite3 connection (synchronous — single user, fine; spec 00).
// openDb() applies schema.sql idempotently (CREATE TABLE IF NOT EXISTS); the
// process-wide default lives behind db(), opened lazily on first use so merely
// importing this module (e.g. in a unit test that injects its own connection)
// touches no disk.
import Database from "better-sqlite3";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dbPath } from "../config/env.js";

export type DB = Database.Database;

// Read alongside this module (src/store/schema.sql); runs under tsx from source.
const SCHEMA = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "schema.sql"),
  "utf8",
);

export function openDb(file: string = dbPath()): DB {
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.exec(SCHEMA);
  return db;
}

let singleton: DB | null = null;

export function db(): DB {
  if (singleton === null) singleton = openDb();
  return singleton;
}
