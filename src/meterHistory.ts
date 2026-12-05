import type { Dashboard } from './model.ts';

import { berlinMidnight, dayMs } from './calendar.ts';

export interface MeterInterval {start:number;end:number;delta:number;rate:number}

export type Meter = 'hotWater'|'coldWater'|'electricity';

export function meterIntervals(dashboard:Dashboard, meter:Meter):MeterInterval[] {
  const identities = new Set(dashboard.eonReadings.map(row=>row.meter));
  const points = meter==='electricity'
    ? identities.size===1 ? dashboard.eonReadings.map(row=>[berlinMidnight(row.date),row.kwh] as const)
      : identities.size===0 ? dashboard.electricityReadings.map(row=>[row.recordedAt,row.kwh] as const) : []
    : dashboard.manualWaterReadings.flatMap(row=>row[meter]===null?[]:[[row.recordedAt,row[meter]] as const]);
  const unique = new Map<number,number>();
  for (const [time,value] of points) {
    const old = unique.get(time);
    unique.set(time,old===undefined||old===value?value:NaN);
  }
  const dated=[...unique].sort(([a],[b])=>a-b);
  return dated.slice(1).flatMap(([end,value],i)=>{
    const [start,before]=dated[i];
    const delta=value-before;
    return Number.isFinite(delta)&&delta>=0?[{start,end,delta,rate:delta*dayMs/(end-start)}]:[];
  });
}

export function usageBetween(intervals: MeterInterval[], start:number, end:number) {
  let covered=0, usage=0;
  for (const interval of intervals) {
    const overlap=Math.min(end,interval.end)-Math.max(start,interval.start);
    if (overlap<=0) continue;
    covered+=overlap;
    usage+=interval.rate*overlap/dayMs;
  }
  if (covered===end-start && end>start) return usage;
}
