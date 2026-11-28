import type { Reading } from './model.ts';

export function offsetMonth(period: string, offset: number) {
  return new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)) - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function usageGroups(data: Reading[]) {
  const groups = new Map<string, Reading[]>();
  for (const row of data.filter((item) => item.role === 'usage')) {
    const key = JSON.stringify([row.scope, row.series, row.unit]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map((rows) => rows.sort((a, b) => b.period.localeCompare(a.period)));
}

export function matchedYear(rows: Reading[], start: string) {
  const values = new Map(rows.map((row) => [row.period, row.value]));
  let current = 0, previous = 0, months = 0;
  for (let i = 0; i < 12; i++) {
    const now = values.get(offsetMonth(start, i));
    const then = values.get(offsetMonth(start, i - 12));
    if (now === undefined || then === undefined) continue;
    current += now;
    previous += then;
    months++;
  }
  return { months, ratio: previous > 0 ? current / previous : undefined };
}

export function buildingPairs(rows: Reading[]) {
  const averages = new Map(rows.filter((r) => r.role === 'comparison' && r.series.endsWith('building-average')).map((r) => [JSON.stringify([r.scope, r.series, r.unit, r.period]), r]));
  return rows.flatMap((own) => {
    if (own.role !== 'comparison' || !own.series.endsWith('building-own')) return [];
    const average = averages.get(JSON.stringify([own.scope, own.series.replace(/-own$/, '-average'), own.unit, own.period]));
    return average ? [{ own, average }] : [];
  }).sort((a,b) => b.own.period.localeCompare(a.own.period));
}
