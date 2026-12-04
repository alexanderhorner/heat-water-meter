import type { Reading } from './model.ts';

export function offsetMonth(period: string, offset: number) {
  return new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)) - 1 + offset, 1)).toISOString().slice(0, 7);
}

// BRUNATA can publish or estimate each side of the monthly comparison independently.
export function buildingPair(rows: Reading[], metric: Reading['metric'], period: string | undefined, publishedOnly = false) {
  if (!period) return;
  const monthly = rows.filter((r) => r.metric === metric && r.period === period && r.role !== 'usage' && (!publishedOnly || r.role !== 'estimate'));
  const modes = metric === 'heat' ? ['weather-building', 'building'] : ['building'];
  for (const mode of modes) {
    const series = metric + ':' + mode;
    const ownRows = monthly.filter((r) => r.series.replace(/:estimate$/, '') === series + '-own')
      .sort((a,b) => Number(a.role === 'estimate') - Number(b.role === 'estimate'));
    for (const own of ownRows) {
      const averages = monthly.filter((r) => r.scope === own.scope && r.unit === own.unit);
      const average = averages.find((r) => r.series === series + '-average') ??
        averages.find((r) => r.series === series + '-average:estimate');
      if (average) return { own, average, weatherAdjusted: mode === 'weather-building' };
    }
  }
}

export function waterIntervals(rows: import('./model.ts').ManualWaterReading[], metric: 'hotWater' | 'coldWater') {
  const valid = rows.filter(row => row[metric] !== null).sort((a,b) => b.recordedAt-a.recordedAt || b.id-a.id);
  return valid.slice(1).map((before,index) => {
    const last = valid[index];
    const volume = last[metric]! - before[metric]!;
    if (volume >= 0 && last.recordedAt > before.recordedAt) {
      return {volume,start:before.recordedAt,end:last.recordedAt};
    }
  });
}
