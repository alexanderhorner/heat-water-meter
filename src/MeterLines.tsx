import { meterIntervals, type Meter } from './meterHistory';
import { berlinDay, dayMs } from './calendar';
import { quantity as number, volume } from './format';
import type { Dashboard } from './model';

const fmt = new Intl.DateTimeFormat('en-GB',{month:'short',day:'numeric',timeZone:'Europe/Berlin'});

export function MeterLines({dashboard,meter,start,end,prior,expected}:{dashboard:Dashboard;meter:Meter;start:number;end:number;prior?:[number,number];expected?:number}) {
  const intervals=meterIntervals(dashboard,meter);
  const lines=([ [start,end],prior ]).flatMap((window,index)=>{
    if (!window) return [];
    const [a,b]=window;
    return intervals.flatMap(row=>row.start<b && row.end>a ? [{...row,a,b,index}] : []);
  });
  const target=expected===undefined?undefined:expected*dayMs/(end-start);
  const peak=Math.max(.001,target??0,...lines.map(row=>row.rate))*1.12;
  const x=(time:number,a:number,b:number)=>38+286*(time-a)/(b-a);
  const y=(rate:number)=>104-90*rate/peak;
  const unit=meter==='electricity'?'kWh/day':'L/day';
  const display=(rate:number)=>number.format(meter==='electricity'?rate:rate*1000);
  const stamp=(time:number)=>meter==='electricity'&&dashboard.eonReadings.length?fmt.format(time):new Date(time).toLocaleString('de-DE',{timeZone:'Europe/Berlin'});
  return <section className="panel utility-history">
    <h3>{meter==='electricity'?'Electricity':meter==='hotWater'?'Hot water':'Cold water'} <small>{unit} · interval average</small></h3>
    {(lines.length>0||target!==undefined) && <svg className="meter-line" viewBox="0 0 334 128" role="img" aria-label={unit+' by meter reading interval'}>
      {[0,.5,1].map(f=><g key={f}><line x1="38" x2="324" y1={y(peak*f)} y2={y(peak*f)} stroke="#d7e3db"/><text x="34" y={y(peak*f)+3} textAnchor="end">{display(peak*f)}</text></g>)}
      {target!==undefined&&<line className="meter-target" x1="38" x2="324" y1={y(target)} y2={y(target)}><title>{display(target)} {unit} expected</title></line>}
      {lines.map(row=><line key={row.index+'-'+row.start} className={row.index?'meter-previous':'meter-current'} x1={x(Math.max(row.a,row.start),row.a,row.b)} x2={x(Math.min(row.end,row.b),row.a,row.b)} y1={y(row.rate)} y2={y(row.rate)}><title>{stamp(row.start)} – {stamp(row.end)} · {volume.format(row.delta)} {meter==='electricity'?'kWh':'m³'} · {display(row.rate)} {unit} average</title></line>)}
      <text x="38" y="122">{fmt.format(start)}</text><text x="324" y="122" textAnchor="end">{fmt.format(new Date(berlinDay.format(end-1)+'T12:00:00Z'))}</text>
    </svg>}
    {!lines.some(row=>row.index===0) && <small>{intervals.length?'No measured interval in this period':'Add a second reading to plot consumption'}</small>}
  </section>;
}
