import { useState } from 'react';
import { monthlyUsage } from './monthlyUsage';
import { offsetMonth } from './insights';
import { money } from './pricing';
import type { Dashboard, Reading } from './model';

const date = new Intl.DateTimeFormat('en-GB',{month:'short',year:'numeric',timeZone:'UTC'});
const fmt = (period:string)=>date.format(new Date(period+'-01T00:00:00Z'));
const number = new Intl.NumberFormat('en',{maximumFractionDigits:2});
const difference = (value:number) => Math.abs(value)<.005 ? 'On expectation' : money(Math.abs(value))+(value>0?' above expected':' below expected');

export function CostOverview({dashboard,readings}:{dashboard:Dashboard;readings:Reading[]}) {
  const current=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit'}).format(new Date());
  const last=offsetMonth(current,-1);
  const initial=readings.find(r=>r.role==='usage'&&r.period<=last)?.period??last;
  const [month,setMonth]=useState(initial);
  const series=monthlyUsage(dashboard,readings,month);
  const rows=series.map(item=>({...item,...item.points[5]}));
  const priced=rows.filter(row=>row.cost!==undefined);
  const complete=priced.filter(row=>row.actual!==undefined);
  const compared=priced.filter(row=>row.expectedCost!==undefined);
  const total=priced.reduce((sum,row)=>sum+row.cost!,0);
  const expectedTotal=compared.reduce((sum,row)=>sum+row.expectedCost!,0);
  const delta=compared.reduce((sum,row)=>sum+row.cost!-row.expectedCost!,0);
  return <div className="cost-overview">
    <section className="cost-hero"><div><p>{complete.length===rows.length?'Total estimated cost':'Estimated cost · partial coverage'}</p>
      <strong>{priced.length?money(total):'—'}</strong>
      {compared.length>0 && <p>{money(expectedTotal)} expected{compared.length<rows.length && ' for compared utilities'}</p>}
      <div className="cost-signal">{compared.length ? difference(delta)+(compared.length<rows.length?' · '+compared.length+' compared':'') : 'Expectation pending'}</div></div>
      <label>Billing month<select value={month} onChange={event=>setMonth(event.target.value)}>{Array.from({length:24},(_,i)=>offsetMonth(last,-i)).concat(initial<offsetMonth(last,-23)?[initial]:[]).map(p=><option key={p} value={p}>{fmt(p)}</option>)}</select></label>
    </section>
    <div className="utility-grid">{rows.map(row=><section className="panel utility" key={row.label}>
      <h2>{row.label}</h2><strong>{row.cost===undefined?'—':money(row.cost)}</strong>
      <span>{row.actual===undefined?(row.hotEnergy===undefined?'Full month pending':number.format(row.hotEnergy)+' kWh · heating only'):number.format(row.actual)+' '+row.unit}</span>
      <small className={row.cost!==undefined && row.expectedCost!==undefined && row.cost>row.expectedCost?'over':'under'}>{row.cost!==undefined && row.expectedCost!==undefined ? difference(row.cost-row.expectedCost) : 'Expectation pending'}</small>
    </section>)}</div>
    <header className="usage-history-heading"><h2>Usage history</h2><div className="usage-key"><span>Actual</span><span>Expected</span></div></header>
    <div className="utility-grid history-grid">{[...series,...(series[1].points.some(p=>p.hotEnergy!==undefined)?[{label:'Water heating energy',unit:'kWh',points:series[1].points.map(p=>({...p,actual:p.hotEnergy,expected:undefined}))}]:[])].map(item=>{
      const peak=Math.max(1,...item.points.flatMap(point=>[point.actual??0,point.expected??0]));
      return <section className="panel utility-history" key={item.label}><h3>{item.label} <small>{item.unit}</small></h3>
        <div className="utility-bars">{item.points.map(point=><div key={point.period} tabIndex={0} title={fmt(point.period)+' · '+(point.actual===undefined?'Pending':number.format(point.actual)+' '+item.unit)+(point.expected===undefined?'':' · Expected '+number.format(point.expected)+' '+item.unit)} aria-label={fmt(point.period)+' actual '+(point.actual??'pending')+' expected '+(point.expected??'pending')+' '+item.unit}>
          <div className="utility-column">{[point.actual,point.expected].map((value,index)=><i key={index} style={{height:value===undefined?0:Math.max(2,value/peak*100)+'%'}}/>)}</div><span>{fmt(point.period).split(' ')[0]}</span></div>)}</div>
      </section>;
    })}</div>
    <details className="price-notes"><summary>Periods and expectations</summary><p>Closed calendar months. Meter estimates require readings covering the entire month and allocate usage between readings by day. Heating uses the building benchmark or the same month last year. Water uses comparable building values or recent daily usage. Electricity uses recent complete months, with fixed charges included. Contract credits appear under Electricity trends.</p></details>
  </div>;
}
