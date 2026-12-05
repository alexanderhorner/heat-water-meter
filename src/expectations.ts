import { berlinDay, berlinMidnight, dayMs } from './calendar.ts';
import type { Meter, MeterInterval } from './meterHistory.ts';

export const householdRates = { electricity:1200, hotWater:11, coldWater:126*365/1000-11 };
export const householdSource = { electricity:'Stromspiegel · 1 person', hotWater:'Warmwasserspiegel · 1 person', coldWater:'German water-use reference' };

export function householdUsage(meter:Meter,start:number,end:number) {
  let total=0;
  for(let cursor=start;cursor<end;){
    const year=Number(berlinDay.format(cursor).slice(0,4));
    const days=(Date.UTC(year+1,0,1)-Date.UTC(year,0,1))/dayMs;
    // The calendar-year boundaries are in Berlin, including during the UTC hour before New Year.
    const next=Math.min(end,berlinMidnight((year+1)+'-01-01'));
    total+=householdRates[meter]*(next-cursor)/(days*dayMs);
    cursor=next;
  }
  return total;
}

function metrics(errors:number[]) {
  const count=errors.length;
  return {count, mae:count?errors.reduce((sum,e)=>sum+Math.abs(e),0)/count:undefined,
    bias:count?errors.reduce((sum,e)=>sum+e,0)/count:undefined};
}

// Interior-reading allocation holdout and forward-only previous-interval forecast.
export function meterDiagnostics(intervals:MeterInterval[],start:number,end:number) {
  const allocation:number[]=[];
  const forecast:number[]=[];
  let lower=0,upper=0,estimate=0,covered=0;
  for(const [i,row] of intervals.entries()){
    if(row.end>end) continue;
    const previous=intervals[i-1];
    if(previous?.end===row.start){
      const combined=previous.delta+row.delta;
      allocation.push(combined*(previous.end-previous.start)/(row.end-previous.start)-previous.delta);
      forecast.push(previous.rate*(row.end-row.start)/dayMs-row.delta);
    }
  }
  for(const row of intervals){
    const overlap=Math.min(row.end,end)-Math.max(row.start,start);
    if(overlap<=0)continue;
    covered+=overlap;
    upper+=row.delta;
    if(overlap===row.end-row.start)lower+=row.delta;
    estimate+=row.rate*overlap/dayMs;
  }
  return {allocation:metrics(allocation),forecast:metrics(forecast),bounds:covered===end-start&&end>start?{lower,upper,estimate}:undefined};
}
