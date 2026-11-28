import { useState } from 'react';
import type { Reading } from './model.ts';
import { buildingPairs, matchedYear, offsetMonth, usageGroups } from './insights.ts';

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const euros = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
const month = (id: string) => new Intl.DateTimeFormat('en', { month:'short', year:'numeric', timeZone:'UTC' }).format(new Date(id + '-01T00:00:00Z'));
const change = (value: number, baseline: number) => {
  if (value === baseline) return 'Unchanged';
  if (baseline <= 0) return 'No positive baseline';
  return number.format(Math.abs(value / baseline - 1) * 100) + '% ' + (value > baseline ? 'higher' : 'lower');
};

export function Insights({ data }: { data: Reading[] }) {
  const groups = usageGroups(data);
  const pairs = buildingPairs(data);
  const periods = [...new Set(pairs.map(({own}) => own.period))];
  const [selected, select] = useState('');
  const period = periods.includes(selected) ? selected : periods[0];
  return <section className="panel explorer insights"><h2>Consumption trends</h2>
    {groups.length ? <div className="table-scroll"><table><thead><tr><th>Latest reading</th><th>Previous month</th><th>Same month last year</th></tr></thead><tbody>{groups.map((rows) => {
      const latest = rows[0];
      const comparison = (offset: number) => {
        const prior = rows.find((r) => r.period === offsetMonth(latest.period, offset));
        return prior ? <>{change(latest.value, prior.value)}<small>from {number.format(prior.value)} {prior.unit}</small></> : 'No reading';
      };
      return <tr key={latest.series + latest.unit}><th>{latest.label}<small>{month(latest.period)} · {number.format(latest.value)} {latest.unit}</small></th><td>{comparison(-1)}</td><td>{comparison(-12)}</td></tr>;
    })}</tbody></table></div> : <p>Awaiting published usage readings.</p>}
    <header className="section-header"><div><h2>Building comparison</h2><p>Your home and the building average for the same month and unit.</p></div>
    {period && <label>Comparison month<select value={period} onChange={(e) => select(e.target.value)}>{periods.map((id) => <option key={id} value={id}>{month(id)}</option>)}</select></label>}</header>
    {period ? <div className="table-scroll"><table><thead><tr><th>Measure</th><th>Your home</th><th>Building average</th><th>Difference</th></tr></thead><tbody>{pairs.filter(({own}) => own.period === period).map(({own, average}) => <tr key={own.series + own.unit}><th>{own.label.replace(' · your home', '')}</th><td>{number.format(own.value)} {own.unit}</td><td>{number.format(average.value)} {own.unit}</td><td>{change(own.value, average.value)}</td></tr>)}</tbody></table></div> : <p>No matched home and building readings are available yet.</p>}
  </section>;
}

export function Billing({ data, scope }: { data: Reading[]; scope: string }) {
  const storage = 'meter-billing-v1/' + scope;
  const [inputs, setInputs] = useState<Record<string,string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storage) ?? '{}');
      return Object.fromEntries(Object.entries(saved).filter(([,v]) => typeof v === 'string')) as Record<string,string>;
    } catch { return {}; }
  });
  const [feedback, setFeedback] = useState('');
  const update = (key: string, value: string) => { setInputs({...inputs, [key]:value}); setFeedback(''); };
  const start = inputs.start ?? new Date().getFullYear() + '-01';
  const validStart = /^\d{4}-(0[1-9]|1[0-2])$/.test(start) && Number(start.slice(0,4)) >= 1900 && Number(start.slice(0,4)) <= 2199;
  const groups = usageGroups(data);
  const fields = groups.map((rows) => {
    const row = rows[0];
    const key = JSON.stringify([row.series, row.unit]);
    const trend = validStart ? matchedYear(rows, start) : { months:0, ratio:undefined };
    return {key, label: row.label + ' (' + row.unit + ')', ...trend};
  });
  const numeric = (key: string) => {
    const raw = inputs[key]?.trim();
    const value = Number(raw);
    return raw && Number.isFinite(value) && value >= 0 ? value : undefined;
  };
  const fixed = numeric('fixed'), advances = numeric('advances');
  const ready = validStart && fixed !== undefined && advances !== undefined && fields.every((field) => numeric(field.key) !== undefined);
  const estimate = (fixed ?? 0) + fields.reduce((total, field) => total + (numeric(field.key) ?? 0) * (field.ratio ?? 1), 0);
  const balance = Math.round((estimate - (advances ?? 0)) * 100) / 100;
  const moneyInput = (key: string, label: string) => <label>{label}<input type="number" min="0" step="0.01" placeholder="€" value={inputs[key] ?? ''} onChange={(e) => update(key,e.target.value)} /></label>;
  return <section className="panel explorer billing"><h2>Annual cost &amp; Nachzahlung</h2>
    <p>Use your last full annual statement. Enter each charge once, and include the same services in your charges and advances. Enter 0 for charges that do not apply.</p>
    <div className="bill-fields"><label>Billing year starts<input type="month" value={start} onChange={(e) => update('start',e.target.value)} /></label>
    {moneyInput('advances','Total advances for these 12 months (€)')}
    {moneyInput('fixed','Expected annual fixed and other costs (€)')}
    {fields.map((f) => <div key={f.key}>{moneyInput(f.key,f.label + ' · last year’s usage charge (€)')}<small>{f.ratio === undefined ? 'Using last year’s charge unchanged. No usable year-on-year baseline.' : change(f.ratio,1) + ' usage across ' + f.months + ' matched month(s).'}</small></div>)}</div>
    <div className="bill-result" aria-live="polite">{ready ? <><strong>{balance > 0 ? 'Possible Nachzahlung' : balance < 0 ? 'Possible credit' : 'Projected balance'} · {euros.format(Math.abs(balance))}</strong><p>Estimated annual cost {euros.format(estimate)} · Advances {euros.format(advances!)} · Through {month(offsetMonth(start,11))}</p></> : 'Enter all amounts and a billing start month to see your projected balance.'}</div>
    <p className="metric-note">Each usage charge scales with published consumption in matching months of this billing year and last year. The projection assumes that trend continues and prices and allocation stay the same. Your final statement may differ.</p>
    <button className="secondary" onClick={() => { try { localStorage.setItem(storage,JSON.stringify({...inputs,start})); setFeedback('Saved on this browser.'); } catch { setFeedback('Browser storage is unavailable.'); } }}>Save on this browser</button> <span role="status">{feedback}</span>
  </section>;
}
