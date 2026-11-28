import type { Reading } from './model.ts';

export function offsetMonth(period: string, offset: number) {
  return new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)) - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function buildingPairs(rows: Reading[]) {
  const averages = new Map(rows.filter((r) => r.role === 'comparison' && r.series.endsWith('building-average')).map((r) => [JSON.stringify([r.scope, r.series, r.unit, r.period]), r]));
  return rows.flatMap((own) => {
    if (own.role !== 'comparison' || !own.series.endsWith('building-own')) return [];
    const average = averages.get(JSON.stringify([own.scope, own.series.replace(/-own$/, '-average'), own.unit, own.period]));
    return average ? [{ own, average }] : [];
  }).sort((a,b) => b.own.period.localeCompare(a.own.period));
}
