import { meterCost } from './meterCosts';
import { reference } from './pricing';
import { comparisonWindow, periodWindow, windowUsage, type PeriodKind } from './usagePeriods';
import { MeterLines } from './MeterLines';
import { addDays, berlinDay, berlinMidnight } from './calendar';
import { useState } from 'react';
import { monthlyUsage } from './monthlyUsage';
import { offsetMonth, waterIntervals } from './insights';
import { money, quantity as number, volume, meterTotal } from './format';
import type { Dashboard, Reading } from './model';

const date = new Intl.DateTimeFormat('en-GB',{month:'short',year:'numeric',timeZone:'UTC'});
const fmt = (period:string)=>date.format(new Date(period+'-01T00:00:00Z'));
const readingDate = new Intl.DateTimeFormat('en-GB',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Berlin'});
const difference = (value:number,label='expected') => Math.abs(value)<.005 ? 'In line with '+label : money(Math.abs(value))+(value>0?' above ':' below ')+label;

export function CostOverview({dashboard,readings}:{dashboard:Dashboard;readings:Reading[]}) {
  const current=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit'}).format(new Date());
  const last=offsetMonth(current,-1);
  const initial=readings.find(r=>r.role==='usage'&&r.period<=last)?.period??last;
  const recordedMonths = [
    ...readings.map(row=>row.period),
    ...dashboard.manualWaterReadings.map(row=>berlinDay.format(row.recordedAt).slice(0,7)),
    ...dashboard.electricityReadings.map(row=>berlinDay.format(row.recordedAt).slice(0,7)),
    ...dashboard.eonReadings.map(row=>row.date.slice(0,7)),
  ];
  const firstMonth = [...recordedMonths,initial].sort()[0];
  const finalMonth = [...recordedMonths,current].sort().at(-1)!;
  const monthOptions:string[]=[];
  for(let period=finalMonth;period>=firstMonth;period=offsetMonth(period,-1)) monthOptions.push(period);
  const [month,setMonth]=useState(initial);
  const [kind,setKind]=useState<PeriodKind>('month');
  const [position,setPosition]=useState(berlinDay.format(new Date()));
  const [compare,setCompare]=useState<'expected'|'previous'|'year'>('expected');
  const window=periodWindow(kind,kind==='month'?month+'-01':position);
  const comparison=compare==='expected'?undefined:comparisonWindow(kind,window[0],compare);
  const chartStart=berlinMidnight(window[0]);
  const fullEnd=berlinMidnight(window[1]);
  const chartEnd=compare==='expected'?Math.max(chartStart+1,Math.min(fullEnd,Date.now())):fullEnd;

  const prior=comparison&&windowUsage(dashboard,readings,kind,comparison);
  const label=compare==='expected'?'Expected':compare==='previous'?'Previous period':'Last year';
  const historyMonth=[last,addDays(window[1],-1).slice(0,7)].sort()[0];
  const series=monthlyUsage(dashboard,readings,historyMonth);
  const selected=windowUsage(dashboard,readings,kind,window);
  const rows=series.map((item,i)=>{
    const row=selected[i], before=prior?.[i];
    const matches=before&&(row.actual===undefined)===(before.actual===undefined);
    return {...item,...row,expected:prior?(matches?before.actual:undefined):row.expected,
      expectedCost:prior?(matches?before.cost:undefined):row.expectedCost};
  });
  const priced=rows.filter(row=>row.cost!==undefined);
  const compared=priced.filter(row=>row.expectedCost!==undefined);
  const total=priced.reduce((sum,row)=>sum+row.cost!,0);
  const comparableCost=compared.reduce((sum,row)=>sum+row.cost!,0);
  const expected=compared.reduce((sum,row)=>sum+row.expectedCost!,0);
  const delta=comparableCost-expected;
  const coverage=rows.every(row=>row.actual!==undefined);
  const installment = dashboard.eonSchedule?.rows.find(row=>row.date.startsWith(month+'-'));
  const waterCoverage = Object.fromEntries((['hotWater','coldWater'] as const).map(metric=>{
    const measured=waterIntervals(dashboard.manualWaterReadings,metric).filter(item=>item&&item.start>=berlinMidnight(window[0])&&item.end<=berlinMidnight(window[1])).filter(item=>item!==undefined);
    const contiguous=measured.length>0&&measured.every((item,i)=>i===0||item.end===measured[i-1].start);
    const interval=contiguous?{start:measured.at(-1)!.start,end:measured[0].end,volume:measured.reduce((sum,item)=>sum+item.volume,0)}:measured[0];
    const prices=dashboard.prices??{};
    const usageCost=interval&&meterCost(prices,'water',interval.start,interval.end,interval.volume);
    const heatingCost=metric==='hotWater'&&interval?interval.volume*reference.hotWaterKwh*(prices.heat?.perKwh??reference.heat):0;
    return [metric,interval&&{...interval,cost:usageCost===undefined?undefined:usageCost+heatingCost}];
  })) as Record<'hotWater'|'coldWater',{start:number;end:number;volume:number;cost?:number}|undefined>;
  const hot=waterCoverage.hotWater,cold=waterCoverage.coldWater;
  const measuredWaterCost=priced.length===0&&hot?.cost!==undefined&&cold?.cost!==undefined&&hot.start===cold.start&&hot.end===cold.end?hot.cost+cold.cost:undefined;
  const energy=series[1].points.map(point=>({...point,actual:point.hotEnergy,expected:point.energyExpected}));
  const charts=[...series,...(energy.some(point=>point.actual!==undefined)?[{label:'Water heating energy',unit:'kWh',points:energy}]:[])];
  const visibleCharts=charts.filter(item=>(item.label==='Heating'||item.label==='Water heating energy') && item.points.some(point=>point.actual!==undefined || point.expected!==undefined));
  return <div className="cost-overview">
    <div className="period-controls">
      <label>Period<select aria-label="Period" value={kind} onChange={event=>setKind(event.target.value as PeriodKind)}><option value="week">Week</option><option value="month">Month</option><option value="year">Year</option></select></label>
      {kind==='month'? <label>Billing month<select value={month} onChange={event=>setMonth(event.target.value)}>{monthOptions.map(p=><option key={p} value={p}>{fmt(p)}</option>)}</select></label> :
        <label>{kind==='week'?'Week containing':'Calendar year'}<input type={kind==='week'?'date':'number'} value={kind==='week'?position:position.slice(0,4)} min={kind==='year'?2000:undefined} max={kind==='week'?berlinDay.format(new Date()):Number(current.slice(0,4))} onChange={event=>{const value=event.target.value;if(kind==='week'&&value)setPosition(value);if(kind==='year'&&/^\d{4}$/.test(value)&&Number(value)>=2000&&Number(value)<=Number(current.slice(0,4)))setPosition(value+'-01-01');}}/></label>}
      <label>Compare with<select aria-label="Compare with" value={compare} onChange={event=>setCompare(event.target.value as typeof compare)}><option value="expected">Expected use</option><option value="previous">Previous {kind}</option><option value="year">Year over year</option></select></label>
      <span>{window[0]} – {addDays(window[1],-1)}{comparison&&' vs '+comparison[0]+' – '+addDays(comparison[1],-1)}</span>
    </div>
    <section className="cost-hero">
      <div><p>{measuredWaterCost!==undefined?'Measured water · estimated cost':coverage?'Total estimated cost':'Estimated cost · partial coverage'}</p><strong className={priced.length||measuredWaterCost!==undefined?undefined:'cost-unavailable'}>{priced.length?money(total):measuredWaterCost!==undefined?money(measuredWaterCost):'No full-period cost'}</strong>
        {measuredWaterCost!==undefined&&hot&&<p>{readingDate.format(hot.start)} – {readingDate.format(hot.end)}</p>}
        {compared.length>0 && <span className={'cost-signal '+(delta>0?'cost-over':'')}>{delta>0?'↑ ':delta<0?'↓ ':''}{difference(delta,label.toLowerCase())}</span>}
      </div>
      <div className="cost-hero-side">
        {compared.length>0 && <div className="cost-match">
          <small>{compared.map(row=>row.actual===undefined&&row.hotEnergy!==undefined?'Water heating':row.label).join(' + ')}</small>
          {([['Used',comparableCost],[label,expected]] as const).map(([label,value])=><div key={label}><span>{label}</span><b>{money(value)}</b><progress aria-label={label} max={Math.max(1,expected,comparableCost)} value={value}/></div>)}
        </div>}
      </div>
    </section>
    <div className="overview-section"><h2>Cost breakdown</h2><a href="#meters">Meter readings →</a></div>
    <div className="utility-grid">{rows.map((row,index)=>{
      const metric=index===1?'hotWater':index===2?'coldWater':undefined;
      const interval=metric&&waterCoverage[metric];
      const lastReading=metric&&dashboard.manualWaterReadings.find(item=>item[metric]!==null && item.recordedAt>=berlinMidnight(window[0]) && item.recordedAt<berlinMidnight(window[1]));
      return <section className={'panel utility utility-'+index} key={row.label}>
      <h3>{row.label}</h3>
      {row.cost===undefined?<>{interval?<strong>{volume.format(interval.volume)} <small>m³</small></strong>:<span className="utility-gap">—</span>}<small>{index===3?kind==='month'?'Needs readings on both sides of month':'Full period needs meter coverage':row.expected!==undefined?(metric?volume:number).format(row.expected)+' '+row.unit+' expected · full period':'No full-month usage'}</small></>:<>
        <strong>{money(row.cost)}</strong>
        <span>{row.actual===undefined?number.format(row.hotEnergy!)+' kWh · water heating':(metric?volume:number).format(row.actual)+' '+row.unit}</span>
        {row.expectedCost!==undefined ? <small className={row.cost>row.expectedCost?'over':'under'}>{difference(row.cost-row.expectedCost,label.toLowerCase())}{compare==='expected'&&row.source&&<span className="benchmark-source">{row.source}</span>}</small> :
          index===3 && kind==='month' && installment && <small>vs {money(installment.cents/100)} scheduled · {money(Math.abs(row.cost-installment.cents/100))} {row.cost>installment.cents/100?'over':'under'}</small>}
      </>}
      {metric && row.actual===undefined && (interval ? <span>{row.cost!==undefined?'Measured · '+volume.format(interval.volume)+' m³ · ':''}{readingDate.format(interval.start)} – {readingDate.format(interval.end)}{interval.cost!==undefined && row.cost===undefined && ' · ≈ '+money(interval.cost)}</span> :
        lastReading ? <span>{meterTotal.format(lastReading[metric]!)} m³ meter total · {readingDate.format(lastReading.recordedAt)} · <a href="#meters">Add next reading</a></span> : <a href="#meters">Add water reading</a>)}
      {index===1 && row.actual!==undefined && row.hotEnergy!==undefined && <span>{number.format(row.hotEnergy)} kWh water heating</span>}
    </section>})}</div>
    <header className="usage-history-heading"><h2>Meter usage</h2><div className="usage-key"><span>Selected period</span><span className={comparison?'key-previous':'key-target'}>{comparison?'Comparison':'Expected'}</span></div></header>
    <div className="utility-grid history-grid">{(['hotWater','coldWater','electricity'] as const).map(meter=>
      <MeterLines key={meter} dashboard={dashboard} meter={meter} start={chartStart} end={chartEnd} prior={comparison&&[berlinMidnight(comparison[0]),berlinMidnight(comparison[1])]} expected={compare==='expected'&&rows[meter==='hotWater'?1:meter==='coldWater'?2:3].expected!==undefined?rows[meter==='hotWater'?1:meter==='coldWater'?2:3].expected!*(chartEnd-chartStart)/(fullEnd-chartStart):undefined}/>
    )}</div>
    <header className="usage-history-heading"><h2>Monthly usage history</h2><div className="usage-key"><span>Usage</span><span>Expected</span></div></header>
    <div className="utility-grid history-grid">{visibleCharts.map(item=>{
      const peak=Math.max(1,...item.points.flatMap(point=>[point.actual??0,point.expected??0]));
      const latest=item.points.findLast(point=>point.actual!==undefined);
      return <section className="panel utility-history" key={item.label}><h3>{item.label} <small>{item.unit}</small></h3><div className="chart-reading">{latest && <strong>{number.format(latest.actual!)} {item.unit}</strong>}{latest && <small>{fmt(latest.period)}{latest.expected!==undefined && ' · '+number.format(latest.expected)+' expected'}</small>}</div>
        <div className="utility-bars">{item.points.map(point=><div key={point.period} tabIndex={0} title={fmt(point.period)+' · '+(point.actual===undefined?'No usage':number.format(point.actual)+' '+item.unit)+(point.expected===undefined?'':' · Expected '+number.format(point.expected)+' '+item.unit)} aria-label={fmt(point.period)+' usage '+(point.actual===undefined?'unavailable':number.format(point.actual))+' expected '+(point.expected===undefined?'unavailable':number.format(point.expected))+' '+item.unit}>
          <div className="utility-column">{[point.actual,point.expected].map((value,index)=><i key={index} style={{height:value===undefined?0:Math.max(2,value/peak*100)+'%'}}/>)}</div><span>{fmt(point.period).split(' ')[0]}</span></div>)}</div>
      </section>;
    })}</div>
    {visibleCharts.length===0 && <p className="empty">No full-month readings in this range.</p>}
    <details className="price-notes"><summary>Benchmark sources</summary><p>Building averages and weather adjustment come from BRUNATA. Household references use 1.200 kWh/year for electricity without electric hot water, 11 m³/year for hot water, and 126 L/day total water minus hot water. KfW 40 describes primary energy relative to a reference building.</p>
    <p><a href="https://www.stromspiegel.de/strom-sparen-stromspartipps/stromverbrauch-singlehaushalt/">Stromspiegel</a> · <a href="https://www.co2online.de/co2online/Multimedia/Publikationen/Warmwasserspiegel_2024_Flyer.pdf">Warmwasserspiegel</a> · <a href="https://www.umweltbundesamt.de/daten/private-haushalte-konsum/wohnen/wassernutzung-privater-haushalte">Water use</a> · <a href="https://www.kfw.de/inlandsfoerderung/Privatpersonen/Neubau/Das-Effizienzhaus/">KfW 40</a></p></details>
  </div>;
}
