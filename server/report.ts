import { addNotice, allReadings, digest, getSetting, setSetting, transaction } from './db.ts';
import type { DB } from './db.ts';
import type { Reading } from '../src/model.ts';

const dateParts = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Berlin' });
const amount = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const oneDay = 86_400_000;
const readingKey = (row: Reading) => [row.scope, row.series, row.unit].join('\0');

export function anomalies(db: DB, changed: Reading[], now: number, initial: boolean) {
  if (initial || !changed.length) return;
  const readings = allReadings(db);
  for (const row of changed) {
    if (row.role !== 'usage' || row.value <= 0 || row.period < monthBefore(dateParts.format(now).slice(0, 7), 3)) continue;
    const past = readings.filter((r) => readingKey(r) === readingKey(row) && r.period < row.period && r.role === 'usage');
    const comparable = row.metric === 'heat'
      ? past.filter((r) => r.period.slice(5) === row.period.slice(5)).slice(0, 3)
      : past.slice(0, 6);
    if (comparable.length < (row.metric === 'heat' ? 1 : 3)) continue;
    const values = comparable.map((r) => r.value).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const baseline = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
    const minimumDifference = row.unit === 'm³' ? 1 : row.unit === 'kWh' ? 15 : 1;
    if (baseline <= 0 || row.value < baseline * 1.6 || row.value - baseline < minimumDifference) continue;
    addNotice(db, { id: `anomaly:${digest(`${readingKey(row)}\0${row.period}`)}`, createdAt: now, kind: 'anomaly', title: `Unusually high ${row.label.toLowerCase()}`, body: `${row.period} recorded ${amount.format(row.value)} ${row.unit}, ${Math.round((row.value / baseline - 1) * 100)}% above the ${row.metric === 'heat' ? 'same-month' : 'recent'} baseline of ${amount.format(baseline)} ${row.unit}.` });
  }
}

export function monthBefore(month: string, count: number) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 - count, 1)).toISOString().slice(0, 7);
}

export function reportWindows(now: number) {
  const today = dateParts.format(now);
  const day = Date.parse(`${today}T00:00:00Z`);
  const daysSinceMonday = (new Date(day).getUTCDay() + 6) % 7;
  const monday = day - daysSinceMonday * oneDay;
  const priorMonday = new Date(monday - 7 * oneDay).toISOString().slice(0, 10);
  return { month: monthBefore(today.slice(0, 7), 1), week: new Date(monday).toISOString().slice(0, 10), priorMonday };
}

function berlinMidnight(date: string) {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  const hours = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', timeZone: 'Europe/Berlin', hourCycle: 'h23' }).format(midnight));
  return midnight - hours * 3_600_000;
}

export function runReports(db: DB, now: number) {
  const windows = reportWindows(now);
  transaction(db, () => {
    for (const kind of ['weekly', 'monthly'] as const) {
      const window = kind === 'weekly' ? windows.week : windows.month;
      const key = `report:${kind}`;
      const last = getSetting(db, key);
      if (last && last >= window) continue;
      if (!last) { setSetting(db, key, window); continue; }
      const all = allReadings(db).filter((r) => r.role === 'usage');
      const latest = all[0]?.period;
      const month = kind === 'monthly' ? windows.month : latest;
      const selected = all.filter((r) => r.period === month);
      if (kind === 'monthly' && !selected.length && Number(dateParts.format(now).slice(8)) < 21) continue;
      setSetting(db, key, window);
      const updates = Number(db.prepare("SELECT count(*) AS total FROM readings WHERE updated_at>=? AND updated_at<? AND role='usage'").get(berlinMidnight(windows.priorMonday), berlinMidnight(windows.week))?.total ?? 0);
      const values = selected.map((r) => `${r.label} ${amount.format(r.value)} ${r.unit}`).join(' · ');
      const body = kind === 'monthly'
        ? values ? `${month}: ${values}` : `BRUNATA has yet to publish readings for ${windows.month}.${latest ? ` Latest available month: ${latest}.` : ''}`
        : `${updates ? `${updates} published readings added or revised since ${windows.priorMonday}.` : 'No newly published readings in the last week.'}${values ? ` Latest available (${month}): ${values}` : ''}`;
      addNotice(db, { id: `${kind}:${window}`, createdAt: now, kind, title: kind === 'weekly' ? 'Weekly usage report' : 'Monthly usage report', body });
    }
  });
}
