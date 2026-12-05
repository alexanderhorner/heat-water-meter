import type { Reading } from './model.ts';

export interface Prices {
  electricityBonus?: number;
  electricity?: { from: string; until?: string; perKwh: number; annualBase: number; source: string }[];
  heat?: { perKwh: number; source: string };
  waterTariffs?: {from:string;until?:string;perM3:number;source:string}[];
  water?: { perM3: number; source: string };
}
export const reference = { electricity: .3797, heat: .1158, water: 2.06 + 2.71, hotWaterKwh: 1.163 * 45 };
const eur = new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR'});
export const money = (value:number) => eur.format(value);

export function readingPrice(prices:Prices, row: Pick<Reading,'value'|'unit'|'metric'>) {
  const unit = row.unit.trim().toLowerCase();
  const heat = prices.heat?.perKwh ?? reference.heat;
  const water = prices.water?.perM3 ?? reference.water;
  if (['m³','m3','m^3'].includes(unit) && (row.metric==='hotWater'||row.metric==='coldWater')) {
    return '≈ '+money(row.value*(water+(row.metric==='hotWater'?reference.hotWaterKwh*heat:0)));
  }
  if (row.metric!=='heat' && row.metric!=='hotWater') return '';
  const denominators:Record<string,string> = {'kwh':'','kwh je m²':'/m²','kwh/m²':'/m²','kwh je nutzeinheit':'/dwelling'};
  return Object.hasOwn(denominators,unit) ? '≈ '+money(row.value*heat)+denominators[unit] : '';
}

// Meter totals span reading intervals. Allocate consumption uniformly where a tariff changes.
export function electricityCost(prices:Prices,kwh:number,start:number,end:number,baseYearDays=365) {
  if (!Number.isFinite(kwh) || kwh<0 || !(end>start)) return;
  const tariffs = (prices.electricity??[]).map(t=>({...t,begin:Date.parse(t.from),finish:t.until?Date.parse(t.until):Infinity})).sort((a,b)=>b.begin-a.begin);
  const edges = [...new Set([start,end,...tariffs.flatMap(t=>[t.begin,t.finish]).filter(t=>t>start && t<end)])].sort((a,b)=>a-b);
  let cost = 0;
  for (let i=1;i<edges.length;i++) {
    const t=tariffs.find(t=>t.begin<=edges[i-1] && t.finish>edges[i-1]);
    const span=edges[i]-edges[i-1];
    cost+=kwh*span/(end-start)*(t?.perKwh??reference.electricity)+span/86400000*(t?.annualBase??0)/baseYearDays;
  }
  return cost;
}

// Archived notices contain formatted usage text. Leave unrelated notices and unknown units untouched.
export function pricedNotice(prices:Prices,notice:{title:string;body:string;kind:string}) {
  if (notice.kind==='sync') return notice.body;
  let metric:Reading['metric']='other';
  const identify=(name:string): Reading['metric'] => {
    const text=name.toLowerCase();
    if (text.includes('hot water')) return 'hotWater';
    if (text.includes('cold water')) return 'coldWater';
    return text.includes('heating')?'heat':'other';
  };
  if (notice.kind==='anomaly') metric=identify(notice.title);
  return notice.body.replace(/\b(Heating|Hot water|Cold water)\b|\b(\d[\d,]*(?:\.\d+)?) (kWh|m³)(?![\w/])/gi,(match,label:string,value:string,unit:string)=>{
    if (label) { metric=identify(label); return match; }
    const estimate=readingPrice(prices,{metric,value:Number(value.replaceAll(',','')),unit});
    return estimate ? match+' ('+estimate+')' : match;
  });
}
