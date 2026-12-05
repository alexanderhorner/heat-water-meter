import { householdUsage, householdSource, meterDiagnostics } from './expectations.ts';
import { meterCost } from './meterCosts.ts';
import { addDays, berlinMidnight, dayMs } from './calendar.ts';
import { meterIntervals, usageBetween } from './meterHistory.ts';
import { monthlyUsage, utilities } from './monthlyUsage.ts';
import { reference } from './pricing.ts';
import { offsetMonth } from './insights.ts';
import type { Dashboard, Reading } from './model.ts';

export type PeriodKind = 'week'|'month'|'year';
export type Window = [string,string];
export type UsagePoint = ReturnType<typeof monthlyUsage>[number]['points'][number];

export function periodWindow(kind:PeriodKind,date:string):Window {
  if (kind==='year') return [date.slice(0,4)+'-01-01',String(Number(date.slice(0,4))+1)+'-01-01'];
  if (kind==='month') return [date.slice(0,7)+'-01',offsetMonth(date.slice(0,7),1)+'-01'];
  const weekday=new Date(date).getUTCDay();
  const monday=addDays(date,-((weekday+6)%7));
  return [monday,addDays(monday,7)];
}

export function comparisonWindow(kind:PeriodKind,start:string,mode:'previous'|'year'):Window {
  if (mode==='previous') return periodWindow(kind,addDays(start,-1));
  if (kind==='week') {
    // ISO week alignment keeps the same weekdays and matches week 53 to week 52 when necessary.
    const thursday=addDays(start,3);
    const year=Number(thursday.slice(0,4));
    const first=periodWindow('week',year+'-01-04')[0];
    const prior=periodWindow('week',(year-1)+'-01-04')[0];
    const weeks=Math.round((Date.parse(start)-Date.parse(first))/(7*dayMs));
    const max=Math.round((Date.parse(first)-Date.parse(prior))/(7*dayMs))-1;
    return periodWindow('week',addDays(prior,Math.min(weeks,max)*7));
  }
  return periodWindow(kind,offsetMonth(start.slice(0,7),-12)+'-01');
}

export function windowUsage(dashboard:Dashboard,readings:Reading[],kind:PeriodKind,window:Window):UsagePoint[] {
  const [start,end]=window;
  if (kind==='month') return monthlyUsage(dashboard,readings,start.slice(0,7)).map(row=>row.points[5]);
  if (kind==='year') {
    const months=Array.from({length:12},(_,i)=>windowUsage(dashboard,readings,'month',periodWindow('month',offsetMonth(start.slice(0,7),i)+'-01')));
    return utilities.map((_,i)=>{
      const points=months.map(month=>month[i]);
      const sum=(key:'actual'|'expected'|'cost'|'expectedCost'|'hotEnergy'|'energyExpected')=>points.every(point=>point[key]!==undefined)?points.reduce((total,point)=>total+point[key]!,0):undefined;
      const actual=sum('actual');
      const hotEnergy=sum('hotEnergy');
      const mixedWater=i===1 && actual===undefined && points.some(point=>point.actual!==undefined);
      return {period:start.slice(0,7),actual,expected:sum('expected'),hotEnergy,energyExpected:sum('energyExpected'),
        cost:mixedWater?undefined:sum('cost'),expectedCost:mixedWater?undefined:sum('expectedCost'),source:'Monthly benchmarks',diagnostics:undefined};
    });
  }
  const a=berlinMidnight(start),b=berlinMidnight(end);
  const prices=dashboard.prices??{};
  return utilities.map((_,i)=>{
    const meter=i===1?'hotWater':i===2?'coldWater':'electricity';
    const intervals=meterIntervals(dashboard,meter);
    const actual=i===0?undefined:usageBetween(intervals,a,b);
    const price=(quantity:number,measured=false)=>i===3?meterCost(prices,'electricity',a,b,quantity,measured?intervals:undefined):
      meterCost(prices,'water',a,b,quantity,measured?intervals:undefined)!+(i===1?quantity*reference.hotWaterKwh*(prices.heat?.perKwh??reference.heat):0);
    const expected=i===0?undefined:householdUsage(meter,a,b);
    return {period:start.slice(0,7),actual,cost:actual===undefined?undefined:price(actual,true),expected,
      expectedCost:expected===undefined?undefined:price(expected),hotEnergy:undefined,energyExpected:undefined,
      source:i===0?undefined:householdSource[meter],diagnostics:i===0?undefined:meterDiagnostics(intervals,a,b)};
  });
}
