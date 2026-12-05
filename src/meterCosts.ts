import { addDays, berlinDay, berlinMidnight, dayMs } from './calendar.ts';
import { usageBetween, type MeterInterval } from './meterHistory.ts';
import { reference, type Prices } from './pricing.ts';

function calendarPosition(time:number) {
  const date=berlinDay.format(time);
  const midnight=berlinMidnight(date);
  return Date.parse(date)/dayMs+(time-midnight)/(berlinMidnight(addDays(date,1))-midnight);
}

export function meterCost(prices:Prices,kind:'electricity'|'water',start:number,end:number,usage:number,intervals?:MeterInterval[]) {
  if (!Number.isFinite(usage) || usage<0 || !(end>start)) return;
  const tariffs=(kind==='electricity'
    ? (prices.electricity??[]).map(t=>({...t,rate:t.perKwh}))
    : (prices.waterTariffs??[]).map(t=>({...t,rate:t.perM3,annualBase:0})))
    .map(t=>({...t,start:berlinMidnight(t.from),end:t.until?berlinMidnight(t.until):Infinity}))
    .sort((a,b)=>b.start-a.start);
  const years:number[]=[];
  for(let year=Number(berlinDay.format(start).slice(0,4))+1;year<=Number(berlinDay.format(end).slice(0,4));year++){
    years.push(berlinMidnight(year+'-01-01'));
  }
  const boundaries=[...new Set([start,end,...[...years,...tariffs.flatMap(t=>[t.start,t.end])].filter(time=>time>start&&time<end)])].sort((a,b)=>a-b);
  let cost=0;
  for(let i=1;i<boundaries.length;i++){
    const a=boundaries[i-1],b=boundaries[i];
    const tariff=tariffs.find(t=>t.start<=a&&t.end>a);
    const quantity=intervals?usageBetween(intervals,a,b):usage*(b-a)/(end-start);
    if(quantity===undefined) return;
    const fallback=kind==='electricity'?reference.electricity:prices.water?.perM3??reference.water;
    const year=Number(berlinDay.format(a).slice(0,4));
    const days=(Date.UTC(year+1,0,1)-Date.UTC(year,0,1))/dayMs;
    cost+=quantity*(tariff?.rate??fallback)+(tariff?.annualBase??0)*(calendarPosition(b)-calendarPosition(a))/days;
  }
  return cost;
}
