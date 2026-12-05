import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { ElectricityReading, EonReading, ManualWaterReading, Notice, Reading } from '../src/model.ts';

export function openDatabase(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, purpose TEXT NOT NULL, expires INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS scopes (id TEXT PRIMARY KEY, label TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS readings (
      scope TEXT NOT NULL REFERENCES scopes(id), series TEXT NOT NULL, period TEXT NOT NULL, unit TEXT NOT NULL,
      metric TEXT NOT NULL, label TEXT NOT NULL, value REAL NOT NULL, role TEXT NOT NULL, first_seen INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (scope, series, period, unit)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS reading_period ON readings (period DESC);
    CREATE TABLE IF NOT EXISTS eon_readings (
      meter TEXT NOT NULL,
      reading_date TEXT NOT NULL,
      kwh REAL NOT NULL CHECK (kwh >= 0),
      reason TEXT NOT NULL,
      PRIMARY KEY (meter, reading_date, kwh, reason)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS eon_reading_date ON eon_readings (reading_date DESC);
    CREATE TABLE IF NOT EXISTS electricity_readings (
      id INTEGER PRIMARY KEY,
      recorded_at INTEGER NOT NULL,
      kwh REAL NOT NULL CHECK (kwh >= 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS manual_water_readings (
      id INTEGER PRIMARY KEY,
      recorded_at INTEGER NOT NULL,
      hot_water REAL CHECK (hot_water >= 0),
      cold_water REAL CHECK (cold_water >= 0),
      CHECK (hot_water IS NOT NULL OR cold_water IS NOT NULL)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS water_submissions (
      reading_id INTEGER PRIMARY KEY REFERENCES manual_water_readings(id),
      submission_id TEXT UNIQUE,
      submitted_at INTEGER NOT NULL,
      replaces INTEGER UNIQUE REFERENCES manual_water_readings(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY, source TEXT NOT NULL, digest TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, content BLOB NOT NULL,
      UNIQUE(source, digest)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sync_runs (id INTEGER PRIMARY KEY, started INTEGER NOT NULL, finished INTEGER, status TEXT NOT NULL, issue TEXT, changes INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS subscriptions (endpoint TEXT PRIMARY KEY, subscription TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS deliveries (
      notice TEXT NOT NULL REFERENCES notices(id), endpoint TEXT NOT NULL REFERENCES subscriptions(endpoint) ON DELETE CASCADE,
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL, sent INTEGER, PRIMARY KEY(notice,endpoint)
    ) STRICT, WITHOUT ROWID;
  `);
  return db;
}

export type DB = ReturnType<typeof openDatabase>;
export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

export function transaction<T>(db: DB, write: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getSetting(db: DB, key: string) {
  return db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value as string | undefined;
}

export function setSetting(db: DB, key: string, value: string) {
  db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
}

export interface Capture {
  scopes: { id: string; label: string }[];
  readings: Reading[];
  snapshots: { source: string; text: string }[];
}

export function saveCapture(db: DB, capture: Capture, now: number) {
  const scope = db.prepare('INSERT INTO scopes VALUES(?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label');
  const snapshot = db.prepare(`INSERT INTO snapshots (source,digest,first_seen,last_seen,content) VALUES(?,?,?,?,?)
    ON CONFLICT(source,digest) DO UPDATE SET last_seen=excluded.last_seen`);
  const knownSnapshot = db.prepare('SELECT 1 FROM snapshots WHERE source=? AND digest=?');
  const upsert = db.prepare(`INSERT INTO readings (scope,series,period,unit,metric,label,value,role,first_seen,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(scope,series,period,unit) DO UPDATE SET metric=excluded.metric,label=excluded.label,value=excluded.value,role=excluded.role,updated_at=excluded.updated_at
    WHERE readings.value!=excluded.value OR readings.label!=excluded.label OR readings.metric!=excluded.metric OR readings.role!=excluded.role`);
  for (const row of capture.scopes) scope.run(row.id, row.label);
  for (const row of capture.snapshots) {
    const hash = digest(row.text);
    snapshot.run(row.source, hash, now, now, knownSnapshot.get(row.source, hash) ? Buffer.alloc(0) : gzipSync(row.text));
  }
  return capture.readings.filter((r) => upsert.run(r.scope, r.series, r.period, r.unit, r.metric, r.label, r.value, r.role, now, now).changes > 0);
}

export const allReadings = (db: DB) => db.prepare('SELECT scope,series,period,unit,metric,label,value,role FROM readings ORDER BY period DESC,scope,series').all() as unknown as Reading[];

export function manualWaterReadings(db: DB, limit = -1, includeReplaced = false): ManualWaterReading[] {
  return db.prepare('SELECT id, recorded_at AS recordedAt, hot_water AS hotWater, cold_water AS coldWater FROM manual_water_readings WHERE (? OR id NOT IN (SELECT replaces FROM water_submissions WHERE replaces IS NOT NULL)) ORDER BY recorded_at DESC, id DESC LIMIT ?').all(Number(includeReplaced), limit) as unknown as ManualWaterReading[];
}

export function addNotice(db: DB, notice: Notice) {
  const { id, createdAt, kind, title, body } = notice;
  const inserted = db.prepare('INSERT OR IGNORE INTO notices VALUES(?,?,?,?,?)').run(id, createdAt, kind, title, body).changes;
  if (inserted) db.prepare('INSERT INTO deliveries (notice,endpoint,next_attempt) SELECT ?, endpoint, ? FROM subscriptions').run(id, createdAt);
}

export function electricityReadings(db: DB, limit = -1): ElectricityReading[] {
  return db.prepare('SELECT id, recorded_at AS recordedAt, kwh FROM electricity_readings ORDER BY id DESC LIMIT ?').all(limit) as unknown as ElectricityReading[];
}

export function eonReadings(db: DB, limit = -1): EonReading[] {
  return db.prepare('SELECT meter, reading_date AS date, kwh, reason FROM eon_readings ORDER BY reading_date DESC, meter, kwh DESC LIMIT ?').all(limit) as unknown as EonReading[];
}
