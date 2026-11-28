import test from 'node:test';
import assert from 'node:assert/strict';
import { chartReadings, decodeCharts } from '../server/brunata.ts';
import { openDatabase, saveCapture, transaction } from '../server/db.ts';
import { anomalies, reportWindows, runReports } from '../server/report.ts';
import type { Reading } from '../src/model.ts';

const chartHTML = `<script type="text/plain" id="chart-data-example">
{
  "chart":{"events":{"load":uvi.AfterLoadDashboard}},
  "series":[
    {"name":"Previous", "valueType":"kWh"},
    {"name":"Selected", "valueType":"kWh", "data":[
      {"x":1775004000000,"y":71,"isHochrechnung":false},
      {"x":1777591200000,"y":43,"isHochrechnung":true}
    ]}
  ]
}
</script>`;

test('reads Berlin calendar months and preserves the estimate flag', () => {
  const [{ chart, raw }] = decodeCharts(chartHTML);
  // Midnight in Germany still falls on the preceding UTC day.
  assert.deepEqual(chartReadings(chart, 'heat', 'Heating', 'monthly').map(({ period, role }) => [period, role]), [['2026-04', 'usage'], ['2026-05', 'estimate']]);
  assert.match(raw, /uvi\.AfterLoadDashboard/);
  assert.throws(() => decodeCharts(chartHTML.replace('uvi.AfterLoadDashboard', 'unknown.run()')), /chart_format_changed/);
});

test('identical polling deduplicates observations while keeping distinct chart revisions', () => {
  using db = openDatabase(':memory:');
  const [{ chart, raw }] = decodeCharts(chartHTML);
  const capture = { scopes: [{ id: 'residence', label: 'Home' }], readings: chartReadings(chart, 'heat', 'Heating', 'monthly'), snapshots: [{ source: 'charts', text: raw }] };
  assert.equal(transaction(db, () => saveCapture(db, capture, 1)).length, 2);
  assert.equal(transaction(db, () => saveCapture(db, capture, 2)).length, 0);
  const revised = { ...capture, snapshots: [{ source: 'charts', text: raw.replace('71', '73') }], readings: capture.readings.map((r) => r.role === 'usage' ? { ...r, value: 73 } : r) };
  assert.equal(transaction(db, () => saveCapture(db, revised, 3)).length, 1);
  assert.deepEqual(db.prepare('SELECT first_seen,last_seen FROM snapshots ORDER BY id').all().map((r) => [r.first_seen, r.last_seen]), [[1, 2], [3, 3]]);
});

test('alerts use actual readings, with a seasonal heat baseline and idempotent reports', () => {
  using db = openDatabase(':memory:');
  const start = Date.parse('2026-10-31T23:30:00Z');
  const readings: Reading[] = ['2025-10', '2026-09', '2026-10'].map((period, i) => ({ scope: 'home', metric: 'heat', series: 'heat:monthly', label: 'Heating', role: 'usage', period, unit: 'kWh', value: [50, 250, 100][i] }));
  const capture = { scopes: [{ id: 'home', label: 'Home' }], readings, snapshots: [] };
  runReports(db, start - 7 * 86_400_000);
  transaction(db, () => { saveCapture(db, capture, start); anomalies(db, readings, start, false); });
  const monday = Date.parse('2026-11-01T23:25:00Z');
  assert.deepEqual(reportWindows(monday), { month: '2026-10', week: '2026-11-02', priorMonday: '2026-10-26' });
  runReports(db, monday); runReports(db, monday);
  const notices = db.prepare('SELECT kind,body FROM notices ORDER BY kind').all();
  assert.deepEqual(notices.map((notice) => notice.kind), ['anomaly', 'monthly', 'weekly']);
  assert.match(String(notices[0].body), /100% above/);
  assert.match(String(notices[1].body), /Heating 100 kWh/);
});
