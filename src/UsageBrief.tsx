import { electricityCost, money, readingPrice } from './pricing';
import { buildingPair, offsetMonth, waterIntervals } from './insights';
import type { Dashboard, Reading } from './model';

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const month = (period: string) => new Date(period + '-01T00:00:00Z').toLocaleDateString('en-GB', {month:'short', year:'numeric', timeZone:'UTC'});
const labels = {heat:'Heating', hotWater:'Hot water', coldWater:'Cold water'};
const volumeFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });
const day = (time:number) => new Date(time).toLocaleDateString('en-GB',{timeZone:'Europe/Berlin',day:'numeric',month:'short',year:'numeric'});
const metrics = ['heat','hotWater','coldWater'] as const;

export function Power({dashboard, detail=false}: {dashboard: Dashboard; detail?:boolean}) {
  const meters = new Map<string, {time:number; value:number}[]>();
  for (const row of dashboard.eonReadings) {
    const points = meters.get(row.meter) ?? [];
    points.push({time:Date.parse(row.date), value:row.kwh});
    meters.set(row.meter, points);
  }
  if (!meters.size && dashboard.electricityReadings.length) meters.set('Local meter', dashboard.electricityReadings.map(r => ({time:r.recordedAt,value:r.kwh})));
  return <section className="brief-panel"><h2>Electricity</h2>{!meters.size && <p>Two dated meter totals will show your average electricity use per day.</p>}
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
        return {start,time,delta,cost:electricityCost(dashboard.prices??{},delta,start,time),rate:delta/((time-start)/86400000)};
      });
      const latest = intervals.at(-1);
      const prior = intervals.at(-2);
      const recent = intervals.slice(-6);
      const maximum = Math.max(.001,...recent.filter(item=>item.rate>=0).map(item=>item.rate));
      const date = (time:number) => new Date(time).toLocaleDateString('en-GB',{timeZone:'UTC'});
      return <div key={meter}>{meters.size > 1 && <h3>{meter}</h3>}{latest && latest.rate >= 0 ? <>
        <strong className="brief-number">{number.format(latest.delta)} <small>kWh</small></strong>
        {latest.cost!==undefined && <small className="cost">≈ {money(latest.cost)} for this interval · {money(latest.cost*86400000/(latest.time-latest.start))}/day</small>}
        <p>{number.format(latest.rate)} kWh/day · {date(latest.start)} – {date(latest.time)}</p>
        {recent.length > 1 && <figure className="power-history"><div>{recent.map(item=><span key={item.time} title={date(item.start)+' – '+date(item.time)+' · '+(item.rate>=0?number.format(item.rate)+' kWh/day · ≈ '+money(item.cost!*86400000/(item.time-item.start))+'/day':'Unavailable')}>
          <i style={{height:item.rate>=0?Math.max(2,100*item.rate/maximum)+'%':0}}/></span>)}</div><figcaption>Daily pace by reading interval</figcaption></figure>}
        {prior && prior.rate > 0 && <p>{number.format(Math.abs(latest.rate/prior.rate-1)*100)}% {latest.rate >= prior.rate ? 'higher':'lower'} daily use than the preceding interval.</p>}
        {detail && <div className="table-scroll"><table><caption>Consumption between meter readings</caption><thead><tr><th>From</th><th>To</th><th>kWh used</th><th>kWh/day</th><th>Est. cost</th></tr></thead><tbody>{[...intervals].reverse().map(item=><tr key={item.time}><td>{date(item.start)}</td><td>{date(item.time)}</td><td>{item.delta>=0?number.format(item.delta):'—'}</td><td>{item.rate>=0?number.format(item.rate):'—'}{item.cost!==undefined && <small className="cost">≈ {money(item.cost*86400000/(item.time-item.start))}/day</small>}</td><td>{item.cost!==undefined?'≈ '+money(item.cost):'—'}</td></tr>)}</tbody></table></div>}
      </> : <p>{history.length && Number.isFinite(history.at(-1)![1]) ? 'Latest total · '+number.format(history.at(-1)![1])+' kWh on '+date(history.at(-1)![0])+'. ' : ''}Two comparable meter totals are needed to calculate consumption.</p>}</div>;
    })}<a className="card-link" href={detail?"#meters/electricity":"#trends/electricity"}>{detail?"Electricity meter log":"Electricity history"} →</a></section>;
}

export function UsageBrief({readings,dashboard,period}: {readings:Reading[];dashboard:Dashboard;period?:string}) {
  const price = (r:Pick<Reading,'value'|'unit'|'metric'>)=>readingPrice(dashboard.prices??{},r);
  const usage = readings.filter(r => r.role === 'usage');
  const comparisons = metrics.flatMap(metric => {
    const pair = buildingPair(readings,metric,period);
    if (!pair || pair.average.value <= 0) return [];
    const label = metric==='hotWater' && /kwh/i.test(pair.own.unit) ? 'Water heating energy' : labels[metric];
    return [{metric, label, cost:price({...pair.own,value:Math.abs(pair.own.value-pair.average.value)}), delta:(pair.own.value/pair.average.value-1)*100, estimated:[pair.own,pair.average].some(r=>r.role==='estimate'), adjusted:pair.weatherAdjusted}];
  }).sort((a,b)=>b.delta-a.delta);
  const lead = comparisons[0];
  const heat = usage.find(row => row.metric === 'heat');
  const heatMonths = heat ? Array.from({length:6}, (_, i) => {
    const id = offsetMonth(heat.period, i - 5);
    const find = (period:string) => usage.find(row => row.series === heat.series && row.unit === heat.unit && row.period === period);
    return {id, now:find(id), prior:find(offsetMonth(id,-12))};
  }) : [];
  const heatMax = Math.max(1,...heatMonths.flatMap(r=>[r.now?.value??0,r.prior?.value??0]));
  return <div className="brief"><section className="brief-hero"><div><p className="brief-kicker">Building comparison {lead?.estimated && '· estimated'} {period && ' / '+month(period)}</p>
    <h2>{lead ? lead.delta>0 ? lead.label+' is '+number.format(lead.delta)+'% above average' : comparisons.length === 1 ? lead.label+' is '+(lead.delta===0?'at average':number.format(-lead.delta)+'% below average') : 'Compared utilities are at or below average' : 'Awaiting a building comparison'}</h2>
    <p>{lead ? 'Compared with the building average for the same month. Each marker shows the difference for one utility.' : 'Comparable home and building readings will appear here when available.'}</p><a className="hero-link" href="#trends/compare">See building comparison →</a></div>
    <div>{comparisons.map(r=><div className="deviation" key={r.metric}><div><b>{r.label}</b><span>{r.delta>0?'+':''}{number.format(r.delta)}% · {r.cost}{r.estimated?' · estimated':''}{r.adjusted?' · weather-adjusted':''}</span></div><div className="axis"><i style={{left: (50+45*r.delta/Math.max(100,...comparisons.map(v=>Math.abs(v.delta))))+'%'}} /></div></div>)}{lead && <small>Below average ←　 |　 → Above average</small>}</div></section>
    <section className="brief-panel"><h2>Heating demand</h2>{heat ? <>
      <strong className="brief-number">{number.format(heat.value)} <small>{heat.unit}</small></strong><small className="cost">{price(heat)}</small><p>{month(heat.period)} · Published heating</p>
      <div className="water-months">{heatMonths.map(r=><div key={r.id}><div className="heat-month">{[r.now,r.prior].map((v,i)=><i key={i} style={{height:v ? Math.max(2,100*v.value/heatMax)+'%' : 0}} title={v && month(v.period)+' · '+number.format(v.value)+' '+v.unit+' · '+price(v)}/>)}</div><small>{month(r.id).split(' ')[0]}</small></div>)}</div>
      <p><b className="hot-key">Current period</b> · Prior year in gray</p></> : <p>Awaiting published heating usage.</p>}</section>
    {(['hotWater','coldWater'] as const).map(metric => {
      const published = usage.filter(item => item.metric === metric);
      const row = published.find(item => /^(m³|m3|m\^3)$/i.test(item.unit.trim()));
      const energy = published.find(item => /^kwh$/i.test(item.unit.trim()));
      const intervals = waterIntervals(dashboard.manualWaterReadings, metric);
      const measured = intervals[0];
      const prior = intervals[1];
      const daily = measured && measured.volume * 86400000/(measured.end-measured.start);
      const priorDaily = prior && prior.volume * 86400000/(prior.end-prior.start);
      const useManual = measured && (!row || new Date(measured.end).toISOString().slice(0,7)>row.period);
      const chart = row && Array.from({length:6},(_,i) => usage.find(item => item.metric===metric && item.period===offsetMonth(row.period,i-5) && item.unit===row.unit));
      const max = Math.max(0.001,...(chart??[]).map(item=>item?.value??0));
      return <section key={metric} className={'brief-panel '+metric}><h2>{labels[metric]}</h2>
        {(useManual || row) && <strong className="brief-number">{useManual?volumeFormat.format(measured.volume):volumeFormat.format(row!.value)} <small>{useManual?'m³':row!.unit}</small></strong>}
        {(useManual || row) && <small className="cost">{useManual?price({metric,value:measured.volume,unit:'m³'}):price(row!)}</small>}
        {useManual ? <p>Meter change · {day(measured.start)} – {day(measured.end)}</p> : <p>{row ? month(row.period)+' · Published usage' : 'Two manual readings or a published month will show consumption.'}</p>}
        {chart && row && <><div className="water-months">{chart.map((item,i)=><div key={i}><div className="heat-month"><i style={{height:item?Math.max(2,100*item.value/max)+'%':0}} title={item && month(item.period)+' · '+volumeFormat.format(item.value)+' '+item.unit+' · '+price(item)}/></div><small>{month(offsetMonth(row.period,i-5)).split(' ')[0]}</small></div>)}</div><p>Monthly BRUNATA usage</p></>}
        {measured && !useManual && <p>Manual meter change · {volumeFormat.format(measured.volume)} m³ · {price({metric,unit:'m³',value:measured.volume})} between {day(measured.start)} and {day(measured.end)}</p>}
        {daily !== undefined && <p>Meter pace · {volumeFormat.format(daily)} m³/day · {price({metric,unit:'m³',value:daily})}/day{priorDaily !== undefined && priorDaily > 0 && ' · '+number.format(Math.abs(daily/priorDaily-1)*100)+'% '+(daily>=priorDaily?'higher':'lower')+' than the previous interval'}</p>}
        {energy && <p>Water heating energy · {number.format(energy.value)} {energy.unit} · {price(energy)} in {month(energy.period)}</p>}
        <a className="card-link" href="#meters">Water meter log →</a></section>;
    })}
    <Power dashboard={dashboard}/></div>;
}
