import { statfsSync } from 'node:fs';
import { addNotice, allReadings, getSetting, saveCapture, setSetting, transaction } from './db.ts';
import type { DB } from './db.ts';
import { PortalError, readBrunata } from './brunata.ts';
import { anomalies, monthBefore, runReports } from './report.ts';
import { sendPending } from './push.ts';
import { dataDir, providerCredentials } from './settings.ts';

const hour = 3_600_000;
const interval = 6 * hour;
const issues: Record<string, string> = {
  chart_format_changed: 'BRUNATA changed its chart format. Previous readings are preserved.',
  portal_mediums_changed: 'The portal’s available meter categories changed unexpectedly.',
  portal_login_challenge: 'BRUNATA asked for a login challenge. Collection is paused for owner review.',
  portal_login_rejected: 'BRUNATA rejected sign-in. Collection is paused for owner review.',
  portal_resident_access_failed: 'The BRUNATA resident landing page no longer opens usage data. Collection is paused for owner review.',
  portal_access_blocked: 'BRUNATA blocked access. Collection is paused for owner review.',
  portal_rate_limit: 'BRUNATA requested a slower polling rate. Collection is temporarily paused.',
  portal_unavailable: 'BRUNATA returned a service error.',
  storage_low: 'The VPS has less than 96 MiB of free space. Collection is waiting for space.',
  interrupted: 'The service stopped during a sync. Collection will retry.',
  collector_behind: 'The collector missed its scheduled check.',
};
export const issueText = (code: string) => issues[code] ?? 'A portal request or data check failed. Previous readings are preserved.';
export const syncState = (db: DB) => {
  const run = db.prepare('SELECT started,status,issue,changes FROM sync_runs ORDER BY id DESC LIMIT 1').get();
  const success = db.prepare("SELECT finished,changes FROM sync_runs WHERE status='ok' ORDER BY id DESC LIMIT 1").get();
  const storedNext = getSetting(db, 'next_sync');
  const paused = getSetting(db, 'sync_paused');
  const nextAttempt = paused ? null : storedNext ? Number(storedNext) : null;
  const counts = db.prepare('SELECT (SELECT count(*) FROM snapshots) AS snapshots').get();
  const configured = getSetting(db, 'provider_configured') === 'yes';
  const issue = paused || (run?.issue ? String(run.issue) : null) || (nextAttempt && Date.now() > nextAttempt + 15 * 60_000 ? 'collector_behind' : null);
  return { lastSuccess: success ? Number(success.finished) : null, lastAttempt: run ? Number(run.started) : null, nextAttempt, status: !configured ? 'unconfigured' : paused ? 'paused' : issue ? 'degraded' : String(run?.status ?? 'pending'), issue: issue ? issueText(issue) : null, changes: Number(success?.changes ?? 0), snapshots: Number(counts?.snapshots ?? 0) };
};

async function synchronize(db: DB, credentials: NonNullable<ReturnType<typeof providerCredentials>>) {
  const started = Date.now();
  if (getSetting(db, 'sync_paused') || Number(getSetting(db, 'next_sync') ?? 0) > started) return;
  const run = transaction(db, () => {
    setSetting(db, 'next_sync', String(started + hour));
    return db.prepare("INSERT INTO sync_runs (started,status) VALUES(?,'running')").run(started).lastInsertRowid;
  });
  try {
    const disk = statfsSync(dataDir);
    if (disk.bavail * disk.bsize < 96 * 1024 * 1024) throw new PortalError('storage_low');
    const capture = await readBrunata(db, credentials);
    const now = Date.now();
    transaction(db, () => {
      const initial = !db.prepare('SELECT 1 FROM readings LIMIT 1').get();
      const changed = saveCapture(db, capture, now);
      anomalies(db, changed, now, initial);
      const latest = allReadings(db).find((r) => r.role === 'usage')?.period;
      const localMonth = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', timeZone: 'Europe/Berlin' }).format(now);
      if (latest && latest < monthBefore(localMonth, 2)) addNotice(db, { id: `stale:${latest}`, createdAt: now, kind: 'sync', title: 'BRUNATA data is stale', body: `The portal is reachable. Its latest published reading is for ${latest}.` });
      db.prepare("UPDATE sync_runs SET status='ok',finished=?,changes=? WHERE id=?").run(now, changed.filter((row) => row.role === 'usage').length, run);
      if (getSetting(db, 'sync_issue')) addNotice(db, { id: `recovered:${run}`, createdAt: now, kind: 'sync', title: 'BRUNATA sync recovered', body: 'The latest scheduled portal check completed successfully.' });
      setSetting(db, 'next_sync', String(now + interval));
      setSetting(db, 'sync_failures', '0');
      setSetting(db, 'sync_issue', '');
      db.prepare('DELETE FROM sync_runs WHERE started<?').run(now - 90 * 24 * hour);
    });
  } catch (error) {
    const now = Date.now();
    const kind = error instanceof PortalError ? error : new PortalError('collection_failed');
    transaction(db, () => {
      const failures = Number(getSetting(db, 'sync_failures') ?? 0) + 1;
      const previous = getSetting(db, 'sync_issue');
      if (previous !== kind.issue) addNotice(db, { id: `sync:${run}`, createdAt: now, kind: 'sync', title: 'BRUNATA sync needs attention', body: issueText(kind.issue) });
      db.prepare("UPDATE sync_runs SET status='failed',finished=?,issue=? WHERE id=?").run(now, kind.issue, run);
      setSetting(db, 'sync_failures', String(failures));
      setSetting(db, 'sync_issue', kind.issue);
      setSetting(db, 'next_sync', String(now + Math.max(kind.wait, Math.min(24, 2 ** Math.min(failures - 1, 5)) * hour)));
      if (kind.pause) setSetting(db, 'sync_paused', kind.issue);
    });
    console.warn(`BRUNATA sync failed (${kind.issue})`);
  }
}

export function startWorker(db: DB, pushSubject: string) {
  const credentials = providerCredentials();
  setSetting(db, 'provider_configured', credentials ? 'yes' : 'no');
  db.prepare("UPDATE sync_runs SET status='failed',issue='interrupted',finished=? WHERE status='running'").run(Date.now());
  let active: Promise<void> | undefined;
  async function run() {
    const now = Date.now();
    runReports(db, now);
    if (credentials) await synchronize(db, credentials);
    await sendPending(db, pushSubject, now);
    setSetting(db, 'worker_heartbeat', String(Date.now()));
  }
  const tick = () => {
    active ??= run().catch(() => console.error('Background worker failed.')).finally(() => { active = undefined; });
  };
  const timer = setInterval(tick, 60_000);
  tick();
  return async () => { clearInterval(timer); await active; };
}
