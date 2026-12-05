import { householdUsage, householdSource, meterDiagnostics } from './expectations.ts';
import { meterCost } from './meterCosts.ts';
import { meterIntervals } from './meterHistory.ts';
import { berlinMidnight } from './calendar.ts';
import { buildingPair, offsetMonth } from './insights.ts';
import { reference } from './pricing.ts';
import type { Dashboard, Reading } from './model.ts';

const volume = /^m[³3]$|^m\^3$/i;
export const utilities = ['Heating','Hot water','Cold water','Electricity'] as const;

export function meterMonth(points: {day?:string; time?:number; value:number}[], month:string) {
  const values = new Map<number,number>();
  for (const point of points) {
    const time = point.time ?? berlinMidnight(point.day!);
    const old = values.get(time);
    values.set(time,old===undefined || old===point.value ? point.value : NaN);
  }
  const start = berlinMidnight(month+'-01');
  const end = berlinMidnight(offsetMonth(month,1)+'-01');
  let covered = 0;
  let amount = 0;
  const ordered = [...values].sort(([a],[b])=>a-b);
  for (let i=1;i<ordered.length;i++) {
    const [before, left] = ordered[i-1];
    const [after, right] = ordered[i];
    const a=before, b=after;
    const overlap=Math.min(b,end)-Math.max(a,start);
    if (overlap<=0) continue;
    if (!Number.isFinite(right-left) || right<left) return;
    covered+=overlap;
    amount+=(right-left)*overlap/(b-a);
  }
  if (covered===end-start) return amount;
}

function median(values:number[]) {
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
}

export function monthlyUsage(dashboard:Dashboard, readings:Reading[], month:string) {
  const prices=dashboard.prices ?? {};
  const heatRate=prices.heat?.perKwh ?? reference.heat;
  const electricityIntervals=meterIntervals(dashboard,'electricity');
  const meters=new Set(dashboard.eonReadings.map(row=>row.meter));
  const power=meters.size===1 ? dashboard.eonReadings.map(row=>({day:row.date,value:row.kwh})) :
    meters.size===0 ? dashboard.electricityReadings.map(row=>({time:row.recordedAt,value:row.kwh})) : [];
  const usage=readings.filter(row=>row.role==='usage');
  const published=(metric:Reading['metric'],unit:RegExp,period:string)=>usage.find(row=>row.metric===metric && unit.test(row.unit.trim()) && row.period===period)?.value;
  const water=(metric:'hotWater'|'coldWater',period:string)=> published(metric,volume,period) ?? meterMonth(
    dashboard.manualWaterReadings.flatMap(row=>row[metric]===null?[]:[{time:row.recordedAt,value:row[metric]}]),period);
  const kwh=(metric:'heat'|'hotWater',period:string)=>published(metric,/^kwh$/i,period);
  const heat=(period:string)=>kwh('heat',period);
  const electricity=(period:string)=>meterMonth(power,period);
  const days=(period:string)=>(Date.parse(offsetMonth(period,1)+'-01')-Date.parse(period+'-01'))/86400000;
  const recent=(get:(period:string)=>number|undefined,period:string)=>{
    const history=Array.from({length:6},(_,i)=>offsetMonth(period,-i-1)).flatMap(p=>{
      const value=get(p);
      return value===undefined?[]:[value/days(p)];
    });
    if (history.length>=3) return median(history)*days(period);
  };
  const expected=(metric:'heat'|'hotWater'|'coldWater',unit:RegExp,get:(period:string)=>number|undefined,period:string)=>{
    const pair=buildingPair(readings,metric,period,true);
    if (pair) {
      if (!pair.weatherAdjusted && unit.test(pair.average.unit.trim())) return {value:pair.average.value,source:'Building average'};
      const actual=get(period);
      if ((metric==='heat' || (metric==='hotWater' && unit.test('kWh') && /kwh/i.test(pair.average.unit))) && actual!==undefined && pair.own.value>0) return {value:actual*pair.average.value/pair.own.value,source:pair.weatherAdjusted?'Weather-adjusted building':'Building average'};
    }
    const value=metric==='heat'?get(offsetMonth(period,-12)):recent(get,period);
    return value===undefined?undefined:{value,source:metric==='heat'?'Same month last year':'Recent usage median'};
  };
  const series=utilities.map((label,index)=>{
    const points=Array.from({length:6},(_,i)=>{
      const period=offsetMonth(month,i-5);
      const start=berlinMidnight(period+'-01'),end=berlinMidnight(offsetMonth(period,1)+'-01');
      const electricityPrice=(value:number,measured=false)=>meterCost(prices,'electricity',start,end,value,measured?electricityIntervals:undefined);
      const waterPrice=(value:number,measured=false)=>meterCost(prices,'water',start,end,value,
        measured&&published(index===1?'hotWater':'coldWater',volume,period)===undefined?meterIntervals(dashboard,index===1?'hotWater':'coldWater'):undefined)!;
      const metric=index===1?'hotWater':'coldWater';
      const waterValue=(p:string)=>water(metric,p);
      const hotEnergy=index===1?kwh('hotWater',period):undefined;
      const actual=index===0?heat(period):index===3?electricity(period):waterValue(period);
      const meter=index===3?'electricity':metric;
      const electricityBaseline=index===3?recent(electricity,period):undefined;
      const benchmark=index===0?expected('heat',/^kwh$/i,heat,period):
        index===3 ? (electricityBaseline===undefined?undefined:{value:electricityBaseline,source:'Recent usage median'}) :
        expected(metric,volume,waterValue,period);
      const volumeBenchmark=benchmark??(index===0?undefined:{value:householdUsage(meter,start,end),source:householdSource[meter]});
      const compare=volumeBenchmark?.value;
      const energyBenchmark=hotEnergy===undefined?undefined:expected('hotWater',/^kwh$/i,p=>kwh('hotWater',p),period);
      const energyExpected=energyBenchmark?.value;
      const diagnostics=index===0?undefined:meterDiagnostics(index===3?electricityIntervals:meterIntervals(dashboard,metric),start,end);
      const hotRate=reference.hotWaterKwh*heatRate;
      const price=(v:number,measured=false)=>index===3?electricityPrice(v,measured):index===0?v*heatRate:waterPrice(v,measured)+(index===1?v*hotRate:0);
      const cost=actual===undefined ? (hotEnergy===undefined?undefined:hotEnergy*heatRate) :
        index===1 && hotEnergy!==undefined ? waterPrice(actual,true)+hotEnergy*heatRate : price(actual,true);
      let expectedCost=compare===undefined?undefined:price(compare);
      if (index===1 && hotEnergy!==undefined) {
        expectedCost=energyExpected===undefined ? undefined : actual===undefined ? energyExpected*heatRate :
          compare===undefined ? undefined : waterPrice(compare)+energyExpected*heatRate;
      }
      const source=index===1&&hotEnergy!==undefined
        ? actual===undefined ? energyBenchmark?.source : [volumeBenchmark?.source,energyBenchmark?.source].filter(Boolean).join(' + ')
        : volumeBenchmark?.source;
      return {period,actual,expected:compare,cost,expectedCost,hotEnergy,energyExpected,source,diagnostics};
    });
    return {label,unit:index===1||index===2?'m³':'kWh',points};
  });
  return series;
}
