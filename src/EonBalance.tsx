import type { Dashboard } from './model';
import { electricityCost, money } from './pricing';

export function EonBalance({dashboard}:{dashboard:Dashboard}) {
  const confirmed = dashboard.eonPayments;
  const schedule = dashboard.eonSchedule;
  const payments = confirmed ?? schedule;
  const tariff = dashboard.prices?.electricity?.at(-1);
  const start = Date.parse(tariff?.from ?? '');
  const readings = dashboard.eonReadings;
  const baseline = readings.filter(row => Date.parse(row.date)===start);
  const latest = payments && readings.find(row => row.date<=payments.through && Date.parse(row.date)>start);
  const comparable = latest && baseline.length===1 && baseline[0].meter===latest.meter && (confirmed || schedule?.meter===latest.meter) && readings.filter(row=>row.date===latest.date).length===1;
  const end = Date.parse(payments?.through??'');
  const firstYearEnd = new Date(start);
  firstYearEnd.setUTCFullYear(firstYearEnd.getUTCFullYear()+1);
  const cost = comparable && end<firstYearEnd.getTime()
    ? electricityCost(dashboard.prices??{}, (latest.kwh-baseline[0].kwh)*(end-start)/(Date.parse(latest.date)-start), start,end)
    : undefined;
  const paid = tariff && payments?.rows.filter(row=>row.date>=tariff!.from && (confirmed ? row.date<=payments.through : row.date<payments.through)).reduce((sum,row)=>sum+row.cents,0);
  const difference = cost===undefined || paid===undefined ? undefined : Math.round(cost*100)-paid;
  const maximum = Math.max(1,cost??0,(paid??0)/100);
  const bonus = dashboard.prices?.electricityBonus;
  return <section className="panel eon-balance">
    <h2>E.ON electricity balance</h2>
    {difference===undefined ? <p>{payments ? 'Waiting for comparable readings from the start of the first contract year.' : 'Waiting for E.ON’s posted payment history.'}</p> : <>
      <strong className="metric-value">{money(Math.abs(difference)/100)}</strong> {difference>0?'Estimated Nachzahlung':difference<0?'Estimated Guthaben':'Estimated balanced'}
      <dl>{[[confirmed?'Paid to E.ON':'Scheduled installments already due',paid!/100],['Estimated electricity charges',cost!]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{money(Number(value))}</dd><progress aria-label={String(label)} value={Number(value)} max={maximum}/></div>)}</dl>
      {!confirmed && <p>Assumes past-due installments were paid. E.ON has yet to confirm those payments in the imported data.</p>}
      <p>Through {payments!.through}. Usage since the {latest!.date} reading is projected at your average daily pace.</p>
    </>}
    {bonus!==undefined && <p>First-bill bonus if eligible · {money(bonus)}{difference!==undefined && ' · Estimated '+(difference/100-bonus>0?'Nachzahlung ':'Guthaben ')+money(Math.abs(difference/100-bonus))+' if credited'}</p>}
  </section>;
}
