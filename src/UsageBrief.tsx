import { buildingPair, offsetMonth } from './insights';
import type { Dashboard, Reading } from './model';

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const month = (period: string) => new Date(period + '-01T00:00:00Z').toLocaleDateString('en-GB', {month:'short', year:'numeric', timeZone:'UTC'});
const labels = {heat:'Heating', hotWater:'Hot water', coldWater:'Cold water'};
const metrics = ['heat','hotWater','coldWater'] as const;

function Power({dashboard}: {dashboard: Dashboard}) {
  const meters = new Map<string, {time:number; value:number}[]>();
  for (const row of dashboard.eonReadings) {
    const points = meters.get(row.meter) ?? [];
    points.push({time:Date.parse(row.date), value:row.kwh});
    meters.set(row.meter, points);
  }
  if (!meters.size && dashboard.electricityReadings.length) meters.set('Local meter', dashboard.electricityReadings.map(r => ({time:r.recordedAt,value:r.kwh})));
  return <section className="brief-panel"><h2>Electricity pace</h2>{!meters.size && <p>Two dated meter totals will show your average electricity use per day.</p>}
    {[...meters].map(([meter, points]) => {
      const byTime = new Map<number,number>();
      for (const point of points) {
        const previous = byTime.get(point.time);
        byTime.set(point.time, previous === undefined || previous === point.value ? point.value : NaN);
      }
      const history = [...byTime].sort(([a],[b]) => a-b);
      const intervals = history.slice(1).map(([time,value],i) => {
        const [start, before] = history[i];
        const delta = value-before;
        return {start,time,delta,rate:delta/((time-start)/86400000)};
      });
      const latest = intervals.at(-1);
      const prior = intervals.at(-2);
      const date = (time:number) => new Date(time).toLocaleDateString('en-GB',{timeZone:'UTC'});
      return <div key={meter}>{meters.size > 1 && <h3>{meter}</h3>}{latest && latest.rate >= 0 ? <>
        <strong className="brief-number">{number.format(latest.rate)} <small>kWh/day</small></strong>
        <p>{number.format(latest.delta)} kWh used · {date(latest.start)} – {date(latest.time)}</p>
        {prior && prior.rate > 0 && <p>{number.format(Math.abs(latest.rate/prior.rate-1)*100)}% {latest.rate >= prior.rate ? 'higher':'lower'} daily use than the preceding interval.</p>}
      </> : <p>Waiting for two comparable meter totals.</p>}</div>;
    })}</section>;
}

export function UsageBrief({readings,dashboard,period}: {readings:Reading[];dashboard:Dashboard;period?:string}) {
  const usage = readings.filter(r => r.role === 'usage');
  const comparisons = metrics.flatMap(metric => {
    const pair = buildingPair(readings,metric,period);
    if (!pair || pair.average.value <= 0) return [];
    return [{metric, delta:(pair.own.value/pair.average.value-1)*100, estimated:[pair.own,pair.average].some(r=>r.role==='estimate'), adjusted:pair.weatherAdjusted}];
  }).sort((a,b)=>b.delta-a.delta);
  const lead = comparisons[0];
  const heat = usage.find(row => row.metric === 'heat');
  const heatMonths = heat ? Array.from({length:6}, (_, i) => {
    const id = offsetMonth(heat.period, i - 5);
    const find = (period:string) => usage.find(row => row.series === heat.series && row.unit === heat.unit && row.period === period);
    return {id, now:find(id), prior:find(offsetMonth(id,-12))};
  }) : [];
  const heatMax = Math.max(1,...heatMonths.flatMap(r=>[r.now?.value??0,r.prior?.value??0]));
  const waterPeriod = usage.filter(r=>r.metric==='hotWater'||r.metric==='coldWater').map(r=>r.period).sort().at(-1);
  const water = Array.from({length:6},(_,i)=>{
    const id = waterPeriod ? offsetMonth(waterPeriod,i-5) : '';
    const hot = usage.find(r=>r.metric==='hotWater' && r.period===id);
    const cold = usage.find(r=>r.metric==='coldWater' && r.period===id);
    return {id,hot,cold,total:hot && cold && hot.unit===cold.unit ? hot.value+cold.value : undefined};
  });
  const current = water.at(-1)!;
  const waterUnit = current.hot?.unit ?? current.cold?.unit;
  const max = Math.max(1,...water.filter(r=>r.hot?.unit===waterUnit).map(r=>r.total??0));
  return <div className="brief"><section className="brief-hero"><div><p className="brief-kicker">Building comparison {lead?.estimated && '· estimated'} {period && ' / '+month(period)}</p>
    <h2>{lead ? lead.delta>0 ? labels[lead.metric]+' is '+number.format(lead.delta)+'% above average' : comparisons.length === 1 ? labels[lead.metric]+' is '+(lead.delta===0?'at average':number.format(-lead.delta)+'% below average') : 'Compared utilities are at or below average' : 'Awaiting a building comparison'}</h2>
    <p>{lead ? 'Compared with the building average for the same month. Each marker shows the difference for one utility.' : 'Comparable home and building readings will appear here when available.'}</p></div>
    <div>{comparisons.map(r=><div className="deviation" key={r.metric}><div><b>{labels[r.metric]}</b><span>{r.delta>0?'+':''}{number.format(r.delta)}%{r.estimated?' · estimated':''}{r.adjusted?' · weather-adjusted':''}</span></div><div className="axis"><i style={{left: (50+45*r.delta/Math.max(100,...comparisons.map(v=>Math.abs(v.delta))))+'%'}} /></div></div>)}{lead && <small>Below average ←　 |　 → Above average</small>}</div></section>
    <section className="brief-panel"><h2>Heating demand</h2>{heat ? <>
      <strong className="brief-number">{number.format(heat.value)} <small>{heat.unit}</small></strong><p>{month(heat.period)} · Published heating</p>
      <div className="water-months">{heatMonths.map(r=><div key={r.id}><div className="heat-month">{[r.now,r.prior].map((v,i)=><i key={i} style={{height:v ? Math.max(2,100*v.value/heatMax)+'%' : 0}} title={v && month(v.period)+' · '+number.format(v.value)+' '+v.unit}/>)}</div><small>{month(r.id).split(' ')[0]}</small></div>)}</div>
      <p><b className="hot-key">Current period</b> · Same month last year in gray</p></> : <p>Awaiting published heating usage.</p>}</section>
    <section className="brief-panel"><h2>Combined water use</h2>{current.total !== undefined && <strong className="brief-number">{number.format(current.total)} <small>{current.hot?.unit}</small></strong>}
    <p>{waterPeriod ? month(waterPeriod) : 'Awaiting published readings'} · Hot and cold water</p>
    {waterPeriod && <div className="water-months">{water.map(r=><div key={r.id}><div className="stack" title={month(r.id)+' · '+(r.total===undefined?'Incomplete':number.format(r.total)+' '+r.hot?.unit)}>
    {r.total!==undefined && r.hot?.unit===waterUnit ? <><i style={{height:100*r.hot!.value/max+'%'}}/><i style={{height:100*r.cold!.value/max+'%'}}/></> : <span>—</span>}</div><small>{month(r.id).split(' ')[0]}</small></div>)}</div>}
    {current.total!==undefined && <p><b className="hot-key">Hot</b> {number.format(current.hot!.value)} · <b className="cold-key">Cold</b> {number.format(current.cold!.value)} {current.hot!.unit}</p>}</section>
    <Power dashboard={dashboard}/></div>;
}
