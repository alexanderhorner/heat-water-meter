import { electricityCost, money } from './pricing';
import type { Dashboard } from './model';

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });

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
