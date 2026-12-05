import { quantity as amount, volume, meterTotal as meterAmount, parseMeterInput } from './format';
import { berlinMidnight } from './calendar';
import { meterCost } from './meterCosts';
import { CostOverview } from './CostOverview';
import { EonBalance } from './EonBalance';
import { Pricing, PriceNotes, useReadingPrice } from './PriceNotes';
import { money, pricedNotice, reference } from './pricing';
import { Power } from "./UsageBrief";
import { StrictMode, useContext, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { decryptEonLogin, encryptEonLogin, eonPasskey, forgetLegacyEonLogin, readLegacyEonLogin } from './eonLogin';
import type { EonCredentials, SavedEonLogin } from './eonLogin';
import type { FormEvent } from 'react';
import type { Dashboard, EonStatus, Reading } from './model.ts';
import { buildingPair, offsetMonth, waterIntervals } from './insights.ts';
import './styles.css';

const stamp = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' });
const monthLabel = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
const fmtMonth = (period: string) => monthLabel.format(new Date(`${period}-01T00:00:00Z`));
const when = (time: number | null) => time ? stamp.format(time) : '—';
const message = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Try again.';
const seriesIdentity = (row: Reading) => `${row.scope}/${row.series.replace(/:estimate$/, '')}/${row.unit}`;
const viewNames = { overview: 'Overview', trends: 'Trends', meters: 'Meters', activity: 'Reports', settings: 'Settings' } as const;
type View = keyof typeof viewNames;

const legacyRoutes: Record<string, string> = {
  'history-title': 'trends', 'detail-title': 'trends/monthly',
  'manual-water-title': 'meters', 'electricity-title': 'meters/electricity',
};
function currentRoute() {
  const hash = location.hash.slice(1);
  return Object.hasOwn(legacyRoutes, hash) ? legacyRoutes[hash] : hash;
}
function Sections({items, active}: {items: [string,string][]; active:string}) {
  return <nav className="sections" aria-label="Page sections">{items.map(([path,label]) =>
    <a key={path} href={'#'+path} aria-current={active === path ? 'page' : undefined}>{label}</a>)}</nav>;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new HttpError(response.status, payload.error ?? 'The service is temporarily unavailable.');
  }
  return response.json();
}

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, string> = {
    heat: 'M12 22c4.4 0 7-2.9 7-6.3 0-3.9-3.1-6.1-3.7-9.4-1.2 1.4-1.7 2.6-1.7 3.7-1.1-2.3-1.7-4.8-1.6-7-3.7 3.3-7 7.9-7 12.7C5 19.1 7.6 22 12 22zm0 0c-1.7 0-3-1.2-3-2.8 0-1.3.7-2.5 3-4.7 2.3 2.2 3 3.4 3 4.7 0 1.6-1.3 2.8-3 2.8z',
    water: 'M12 2.5C9.8 5.8 5 10.8 5 15a7 7 0 0 0 14 0c0-4.2-4.8-9.2-7-12.5zM8.5 15.5a3.5 3.5 0 0 0 2 2.6',
    overview: 'M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z',
    trends: 'M3 3v18h18M6 15l5-6 4 3 6-7',
    meters: 'M4 13a8 8 0 1 1 16 0v5H4zm8 0 4-5',
    activity: 'M2 12h5l3-8 4 16 3-8h5',
    settings: 'M4 7h16M4 17h16M9 4v6m6 4v6',
    key: 'M11 9a5 5 0 1 1-1.6-3.6A5 5 0 0 1 11 9zm-.9 3.1L21 23m-5-5 3-3m-1 5 3-3',
    bell: 'M18 8a6 6 0 0 0-12 0c0 8-3 8-3 10h18c0-2-3-2-3-10zM10 21h4',
    lock: 'M6 11h12a1 1 0 0 1 1 1v8H5v-8a1 1 0 0 1 1-1zM8 11V8a4 4 0 1 1 8 0v3m-4 3v3',
    clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-15v5l3 2',
  };
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name] ?? paths.water} /></svg>;
}

function Brand() {
  return <div className="brand"><img alt="" src="/icon.svg" /><div>Heat &amp; Water</div></div>;
}

async function addPasskey(code?: string) {
  const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>('passkeys/register/options', 'POST', code ? { code } : {});
  await api('passkeys/register/verify', 'POST', await startRegistration({ optionsJSON: { ...optionsJSON, extensions: { ...optionsJSON.extensions, prf: {} } } }));
}

function Login({ needsSetup, onSignIn }: { needsSetup: boolean; onSignIn: () => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function unlock() {
    setError(''); setBusy(true);
    try {
      if (needsSetup) await addPasskey(code.trim());
      else {
        const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>('passkeys/authenticate/options', 'POST');
        await api('passkeys/authenticate/verify', 'POST', await startAuthentication({ optionsJSON }));
      }
      onSignIn();
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <main className="entry"><Brand /><section className="entry-card panel"><span className="icon-tile aqua"><Icon name="lock" size={26} /></span><h1>{needsSetup ? 'Set up your passkey' : 'Unlock your dashboard'}</h1><p>{needsSetup ? 'Use the one-time setup code to enroll your personal passkey.' : 'Use your passkey to view your private meter readings and reports.'}</p><form onSubmit={(e) => { e.preventDefault(); void unlock(); }}>{needsSetup && <label>Setup code<input autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} required /></label>}<button className="primary" disabled={busy}><Icon name="key" size={18} />{busy ? 'Waiting for passkey…' : needsSetup ? 'Create passkey' : 'Sign in with passkey'}</button></form>{error && <p role="alert" className="error">{error}</p>}</section></main>;
}

function ReadingExplorer({ data }: { data: Reading[] }) {
  const price = useReadingPrice();
  const [selection, select] = useState('');
  const periods = [...new Set(data.map((row) => row.period))].sort().reverse();
  const latestPublished = data.find((row) => row.role === 'usage')?.period;
  const period = periods.includes(selection) ? selection : latestPublished ?? periods[0];
  if (!period) return null;
  const priorPeriod = `${Number(period.slice(0, 4)) - 1}${period.slice(4)}`;
  const groups = new Map<string, { label: string; published?: Reading; estimate?: Reading }>();
  const previous = new Map<string, Reading>();
  for (const row of data) {
    const key = seriesIdentity(row);
    if (row.period === priorPeriod && row.role !== 'estimate') previous.set(key, row);
    if (row.period !== period) continue;
    const group = groups.get(key) ?? { label: row.label.replace(/ · BRUNATA estimate$/, '') };
    if (row.role === 'estimate') group.estimate = row;
    else group.published = row;
    groups.set(key, group);
  }
  const value = (row?: Reading) => row ? `${amount.format(row.value)} ${row.unit} ${price(row)}` : '—';
  return <section className="panel explorer">
    <header className="section-header"><div><h2 id="detail-title">Monthly detail</h2><p>Usage and comparison readings for one month.</p></div>
      <label>Reading month <select value={period} onChange={(event) => select(event.target.value)}>{periods.map((id) => <option key={id} value={id}>{fmtMonth(id)}</option>)}</select></label>
    </header>
    <div className="reading-cards" aria-label="Monthly readings">{[...groups].map(([key, group])=>
      <article key={key}><h3>{group.label}</h3>{([
        ['Published',group.published],['BRUNATA estimate',group.estimate],[fmtMonth(priorPeriod),previous.get(key)],
      ] as const).map(([label,row])=>row&&<div key={label}><span>{label}</span><b>{value(row)}</b></div>)}</article>
    )}</div>
  </section>;
}

function Chart({ data }: { data: Reading[] }) {
  const price = useReadingPrice();
  const [selection, setSelection] = useState('');
  const [range, setRange] = useState('12');
  const [compare, setCompare] = useState(false);
  const groups = new Map<string, Reading[]>();
  for (const row of data) {
    const key = seriesIdentity(row);
    const existing = groups.get(key);
    if (existing) existing.push(row);
    else groups.set(key, [row]);
  }
  const options = [...groups].sort(([, a], [, b]) => Number(b.some((r) => r.role === 'usage')) - Number(a.some((r) => r.role === 'usage')) || a[0].label.localeCompare(b[0].label));
  const key = groups.has(selection) ? selection : options[0]?.[0] ?? '';
  const ordered = [...(groups.get(key) ?? [])].sort((a, b) => a.period.localeCompare(b.period));
  const last = ordered.at(-1);
  const cutoff = last && range !== 'all' ? new Date(Date.UTC(Number(last.period.slice(0, 4)), Number(last.period.slice(5)) - Number(range), 1)).toISOString().slice(0, 7) : '';
  const visible = range === 'all' ? ordered : ordered.filter((row) => row.period >= cutoff);
  const published = visible.filter((r) => r.role !== 'estimate');
  const total = published.reduce((sum, row) => sum + row.value, 0);
  const peak = published.reduce<Reading | undefined>((best, row) => !best || row.value > best.value ? row : best, undefined);
  const publishedByMonth = new Map(ordered.filter(r => r.role !== 'estimate').map(r => [r.period, r]));
  const months: string[] = [];
  if (last) {
    for (let month = cutoff || ordered[0].period; month <= last.period; month = offsetMonth(month, 1)) months.push(month);
  }
  const slots = months.map(period => ({
    period,
    readings: visible.filter(row => row.period === period),
    prior: compare ? publishedByMonth.get(offsetMonth(period, -12)) : undefined,
  }));
  const values = [...visible.map(row => row.value), ...slots.map(slot => slot.prior?.value ?? 0)];
  const ceiling = Math.max(1, ...values) * 1.1;
  const floor = Math.min(0, ...values);
  const ticks = Array.from({ length: 5 }, (_, i) => ceiling - (ceiling - floor) * (i / 4));
  const gap = 596 / Math.max(months.length, 1);
  const y = (n: number) => 16 + (ceiling - n) / (ceiling - floor) * 200;
  return <section className="panel chart" aria-labelledby="history-title"><header className="section-header"><div><h2 id="history-title">Usage history</h2><p>{visible.length ? `${fmtMonth(months[0])} – ${fmtMonth(visible[visible.length - 1].period)}` : 'Monthly readings from BRUNATA'}</p></div><div className="chart-controls"><select aria-label="Usage series" value={key} onChange={(e) => setSelection(e.target.value)} disabled={!options.length}>{options.length ? options.map(([id, rows]) => <option key={id} value={id}>{rows.find((r) => r.role !== 'estimate')?.label ?? rows[0].label.replace(' · BRUNATA estimate', '')} ({rows[0].unit})</option>) : <option value="">No readings</option>}</select><select aria-label="Time range" value={range} onChange={(e) => setRange(e.target.value)}><option value="6">6 months</option><option value="12">12 months</option><option value="all">All time</option></select></div></header>
  {last && visible.length ? <><dl className="range-stats">
    <div><dt>Published months</dt><dd>{published.length}</dd></div>
    <div><dt>Monthly average</dt><dd>{published.length ? `${amount.format(total / published.length)} ${last.unit} ${price({...last,value:total/published.length})}` : '—'}</dd></div>
    <div><dt>Highest published</dt><dd>{peak ? `${amount.format(peak.value)} ${peak.unit} ${price(peak)}` : '—'} {peak && <small>{fmtMonth(peak.period)}</small>}</dd></div>
  </dl><div className="plot"><svg viewBox="0 0 680 250" role="img" aria-label={`${last.label} monthly usage chart`}>
    {ticks.map((n, i) => <g key={i}><line x1="61" x2="668" y1={y(n)} y2={y(n)} className="grid-line" /><text x="52" y={y(n) + 4} textAnchor="end">{amount.format(n)}</text></g>)}
    {slots.map(({ period, readings, prior }, i) => {
      const x = 66 + (i + .5) * gap;
      const width = Math.min(40, gap * .72) / Math.max(1, readings.length);
      const date = new Date(period + '-01T00:00:00Z');
      return <g key={period}>
        {readings.map((row, j) => <rect key={row.role} className={row.role === 'estimate' ? 'estimate-bar' : row.metric === 'heat' ? 'heat-bar' : 'water-bar'}
          x={x + (j - readings.length / 2) * width} y={Math.min(y(0), y(row.value))} width={width} height={Math.max(2, Math.abs(y(0) - y(row.value)))} rx="3">
          <title>{fmtMonth(period)} · {amount.format(row.value)} {row.unit} · {price(row)} · {row.role === 'estimate' ? 'Estimate' : 'Published'}</title></rect>)}
        {prior && <circle cx={x} cy={y(prior.value)} r="4" className="prior-point"><title>{fmtMonth(prior.period)} · {amount.format(prior.value)} {prior.unit} · {price(prior)}</title></circle>}
        {i % Math.max(1, Math.ceil(slots.length / 8)) === 0 && <text x={x} y="238" textAnchor="middle">{shortMonth.format(date)} ’{period.slice(2,4)}</text>}
      </g>;
    })}
  </svg></div><div className="plot-footer"><p className="legend"><span style={{background: last.metric === 'heat' ? 'var(--amber)' : 'var(--aqua)'}} aria-hidden="true" /> Published values {visible.some((r) => r.role === 'estimate') && <><span className="estimate-swatch" aria-hidden="true" /> BRUNATA estimates</>}{compare && <><span className="prior-swatch" />Prior year</>}</p><label><input type="checkbox" checked={compare} onChange={event => setCompare(event.target.checked)} /> Compare prior year</label></div><details><summary>View values</summary><div className="table-scroll"><table><thead><tr><th>Period</th><th>Value</th><th>Source</th>{compare && <th>Prior year published</th>}</tr></thead><tbody>{[...visible].reverse().map((r) => <tr key={r.period + r.role}><td>{fmtMonth(r.period)}</td><td>{amount.format(r.value)} {r.unit}<small className="cost">{price(r)}</small></td><td>{r.role === 'estimate' ? 'BRUNATA estimate' : 'Published'}</td>{compare && <td>{publishedByMonth.has(offsetMonth(r.period, -12)) ? amount.format(publishedByMonth.get(offsetMonth(r.period, -12))!.value) + ' ' + r.unit + ' '+price(publishedByMonth.get(offsetMonth(r.period, -12))!) : '—'}</td>}</tr>)}</tbody></table></div></details></> : <p className="empty">The first successful BRUNATA sync will populate this chart.</p>}</section>;
}

function SyncBadge({ sync }: { sync: Dashboard['sync'] }) {
  const names: Record<string, string> = { ok: 'Sync healthy', paused: 'Sync paused', degraded: 'Sync needs attention', running: 'Sync in progress', pending: 'Awaiting first sync', unconfigured: 'Source unconfigured' };
  return <span className={`pill ${sync.status === 'ok' ? 'healthy' : sync.issue ? 'warning' : ''}`}><span aria-hidden="true" />{names[sync.status] ?? 'Awaiting sync'}</span>;
}

function difference(value: number, baseline: number, unit: string) {
  if (value === baseline) return 'On par';
  const delta = Math.abs(value - baseline);
  const magnitude = baseline > 0 ? amount.format(delta / baseline * 100) + '%' : amount.format(delta) + ' ' + unit;
  return magnitude + (value > baseline ? ' higher' : ' lower');
}

function ManualWaterReadings({ readings, onSave }: { readings: Dashboard['manualWaterReadings']; onSave: () => void }) {
  const prices = useContext(Pricing);
  const intervals = {hotWater:waterIntervals(readings,'hotWater'),coldWater:waterIntervals(readings,'coldWater')};
  const waterCost = (metric:'hotWater'|'coldWater', interval:{start:number;end:number;volume:number}) => {
    const cost=meterCost(prices,'water',interval.start,interval.end,interval.volume);
    const heat=metric==='hotWater'?interval.volume*reference.hotWaterKwh*(prices.heat?.perKwh??reference.heat):0;
    return cost===undefined?undefined:cost+heat;
  };
  const [submissionId,setSubmissionId] = useState(()=>crypto.randomUUID());
  const [replace,setReplace] = useState<Dashboard['manualWaterReadings'][number]>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const hot = data.get('hotWater');
    const cold = data.get('coldWater');
    const time = String(data.get('recordedAt')??'');
    if (!String(hot??'').trim() && !String(cold??'').trim()) {
      setFeedback({ text: 'Enter at least one meter reading.', error: true });
      return;
    }
    setBusy(true);
    setFeedback(undefined);
    try {
      await api('manual-water-readings', 'POST', {
        submissionId, replaces:replace?.id, recordedAt:time ? new Date(time).getTime() : undefined,
        hotWater: parseMeterInput(hot),
        coldWater: parseMeterInput(cold),
      });
      form.reset();
      setSubmissionId(crypto.randomUUID());
      setReplace(undefined);
      setFeedback({ text: 'Meter readings saved.' });
      onSave();
    } catch (error) {
      setFeedback({ text: message(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  const display = (value: number | null) => value === null ? '—' : meterAmount.format(value);
  return <section className="panel manual-water" aria-labelledby="manual-water-title">
    <h2 id="manual-water-title">Manual water readings</h2>
    <p>Enter the total shown on either meter.</p>
    <form key={replace?.id??0} onSubmit={save}>
      <label>Hot water meter (m³)<input name="hotWater" defaultValue={replace?.hotWater==null?undefined:meterAmount.format(replace.hotWater).replaceAll('.','')} type="text" inputMode="decimal" placeholder="0,000" disabled={busy} /></label>
      <label>Cold water meter (m³)<input name="coldWater" defaultValue={replace?.coldWater==null?undefined:meterAmount.format(replace.coldWater).replaceAll('.','')} type="text" inputMode="decimal" placeholder="0,000" disabled={busy} /></label>
      <label>Reading time (optional, local)<input name="recordedAt" type="datetime-local" step="1" disabled={busy}/></label>
      {replace && <button type="button" onClick={()=>setReplace(undefined)}>Cancel correction</button>}
      <button className="primary" type="submit" disabled={busy}>{busy ? 'Saving…' : replace ? 'Save correction' : 'Save readings'}</button>
    </form>
    {feedback && <p className={feedback.error ? 'error' : undefined} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {readings.length>0 && <dl className="range-stats">{(['hotWater','coldWater'] as const).map(metric=>{
      const interval = intervals[metric][0];
      const cost = interval && waterCost(metric,interval);
      return <div key={metric}><dt>{metric==='hotWater'?'Hot':'Cold'} water consumed</dt><dd>{interval ? volume.format(interval.volume)+' m³'+(cost===undefined?'':' · ≈ '+money(cost)):'—'}</dd><small>{interval ? when(interval.start)+' – '+when(interval.end) : 'Needs two comparable readings'}</small></div>;
    })}</dl>}
    {readings.length > 0 && <ul className="reading-cards" aria-label="Recent manual water readings">
      {readings.map(row=><li key={row.id}><time dateTime={new Date(row.recordedAt).toISOString()}>{when(row.recordedAt)}</time>
        {(['hotWater','coldWater'] as const).map(metric=>{
          if(row[metric]===null)return null;
          const sameTime=readings.filter(item=>item.recordedAt===row.recordedAt&&item[metric]!==null);
          const interval=sameTime.length===1?intervals[metric].find(item=>item?.end===row.recordedAt):undefined;
          const comparable=interval&&readings.filter(item=>item.recordedAt===interval.start&&item[metric]!==null).length===1?interval:undefined;
          const cost=comparable&&waterCost(metric,comparable);
          return <div key={metric}><span>{metric==='hotWater'?'Hot water':'Cold water'} · m³</span><b>{display(row[metric])}</b>
            <small className="reading-change">{comparable ? '+'+volume.format(comparable.volume)+' m³'+(cost===undefined?'':' · ≈ '+money(cost)) : 'No comparable prior reading'}</small>
          </div>;
        })}
        <button type="button" className="secondary" disabled={busy} onClick={()=>{setReplace(row);setSubmissionId(crypto.randomUUID());document.getElementById('manual-water-title')?.scrollIntoView();}}>Correct</button>
      </li>)}
    </ul>}
  </section>;
}

const eonMeterUrl = 'https://www.eon.de/de/meineonda/mein-zaehlerstand.html';
const eonLoginUrl = 'https://www.eon.de/de/mein-eon.html';
const eonDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });

function EonLink({ url, children }: { url: string; children: string }) {
  // iOS Home Screen apps normally open HTTPS links in Safari View Controller.
  const iosHomeScreen = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return <a className="secondary button" href={iosHomeScreen ? `x-safari-${url}` : url}
    target={iosHomeScreen ? undefined : '_blank'} rel="external noopener noreferrer">{children}</a>;
}

function EonConnection({ refresh }: { refresh: () => void }) {
  const [status, setStatus] = useState<EonStatus>();
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<SavedEonLogin>();
  const [legacy, setLegacy] = useState(readLegacyEonLogin);
  const pendingSave = useRef<SavedEonLogin>(undefined);
  const remembered = saved ?? legacy;

  function clearLegacy() {
    forgetLegacyEonLogin();
    setLegacy(undefined);
  }

  async function forgetLogin() {
    setBusy(true);
    setError('');
    try {
      await api('eon/login', 'DELETE');
      clearLegacy();
      setSaved(undefined);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  async function unlockLogin(login?: SavedEonLogin) {
    const options = await api<PublicKeyCredentialRequestOptionsJSON>('passkeys/authenticate/options', 'POST');
    return eonPasskey(options, assertion => api('passkeys/authenticate/verify', 'POST', assertion), login?.credentialId);
  }

  useEffect(() => {
    let mounted = true;
    void api<EonStatus>('eon').then((value) => { if (mounted) setStatus(value); })
      .catch((failure) => { if (mounted) setError(message(failure)); });
    void api<{ login: SavedEonLogin | null }>('eon/login').then(({ login }) => {
      if (!mounted) return;
      setSaved(login ?? undefined);
      if (login) {
        forgetLegacyEonLogin();
        setLegacy(undefined);
      }
    }).catch((failure) => { if (mounted) setError(message(failure)); });
    return () => { mounted = false; };
  }, []);

  async function action(path: string, method = 'POST', body?: unknown, prepare?: () => Promise<EonCredentials>) {
    setBusy(true);
    setError('');
    try {
      const current = await api<EonStatus>(path, method, prepare ? await prepare() : body);
      if (path === 'eon/cancel' || method === 'DELETE') pendingSave.current = undefined;
      if (method === 'DELETE') {
        clearLegacy();
        setSaved(undefined);
      }
      if ((path === 'eon/connect' || path === 'eon/verify') && !current.codePending) {
        const login = pendingSave.current;
        pendingSave.current = undefined;
        if (current.connected && login) {
          try {
            await api('eon/login', 'PUT', login);
            setSaved(login);
            clearLegacy();
          } catch {
            setError('E.ON is connected, but the encrypted login could not be saved.');
          }
        }
      }
      setStatus(current);
      setConnecting(false);
      if (current.connected) refresh();
    } catch (failure) {
      setError(message(failure));
      try {
        const current = await api<EonStatus>('eon');
        if (!current.codePending) pendingSave.current = undefined;
        setStatus(current);
      } catch { /* retain the action error */ }
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    if (status?.codePending) {
      void action('eon/verify', 'POST', { code: String(values.get('code')).trim() });
    } else {
      const password = form.elements.namedItem('password') as HTMLInputElement;
      const body = { email: String(values.get('email')).trim(), password: password.value };
      pendingSave.current = undefined;
      void action('eon/connect', 'POST', undefined, async () => {
        if (values.has('remember')) {
          const { key, credentialId } = await unlockLogin();
          pendingSave.current = await encryptEonLogin(body, key, credentialId);
        }
        return body;
      });
    }
  }

  return <section className="panel settings-panel" aria-labelledby="eon-settings-title">
    <h2 id="eon-settings-title">Mein E.ON</h2>
    {status?.connected && <p>Checks saved readings daily. Last successful check {when(status.lastSuccess)}.</p>}
    {status?.issue === 'renew' && <p role="status">Your E.ON session expired. Sign in again to resume automatic checks.</p>}
    {status?.issue === 'retry' && <p role="status">The last check failed. The tracker will retry in six hours.</p>}
    {status && !status.enabled && <p>The automatic connection is unavailable on this server.</p>}
    {status?.enabled && (status.codePending || connecting) && <form className="eon-form" onSubmit={submit}>
      {status.codePending ? <label>Email verification code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required disabled={busy} /></label> : <>
        <label>E.ON email<input name="email" type="email" autoComplete="username" required disabled={busy} /></label>
        <label>E.ON password<input name="password" type="password" autoComplete="current-password" required disabled={busy} /></label>
        <label className="eon-remember"><input name="remember" type="checkbox" defaultChecked disabled={busy} /> Save encrypted with a passkey</label>
      </>}
      <div className="actions">
        <button className="primary" type="submit" disabled={busy}>{status.codePending ? 'Verify and import' : 'Sign in'}</button>
        <button className="secondary" type="button" disabled={busy} onClick={() => status.codePending ? void action('eon/cancel') : setConnecting(false)}>Cancel</button>
      </div>
    </form>}
    {error && <p className="error" role="alert">{error}</p>}
    {busy && <p role="status">Working on your E.ON connection…</p>}
    <div className="actions">
      {status?.enabled && !status.codePending && !connecting && remembered && <button className="primary" disabled={busy} onClick={() => {
        pendingSave.current = undefined;
        void action('eon/connect', 'POST', undefined, async () => {
          const credentials = await decryptEonLogin(remembered, (await unlockLogin(remembered)).key);
          if (!saved) pendingSave.current = remembered;
          return credentials;
        });
      }}>Use saved E.ON login</button>}
      {remembered && !status?.codePending && !connecting && <button className="secondary" disabled={busy} onClick={() => void forgetLogin()}>Forget saved login</button>}
      {status?.enabled && !status.codePending && !connecting && <button className="secondary" disabled={busy} onClick={() => setConnecting(true)}>{status.connected ? 'Renew sign-in' : 'Connect E.ON'}</button>}
      {status?.connected && !status.codePending && !connecting && <>
        <button className="secondary" disabled={busy} onClick={() => void action('eon/sync')}>Refresh readings</button>
        <button className="secondary" disabled={busy} onClick={() => void action('eon', 'DELETE')}>Disconnect</button>
      </>}
      <EonLink url={eonLoginUrl}>Open Mein E.ON</EonLink>
      <EonLink url={eonMeterUrl}>Enter Zählerstand on E.ON</EonLink>
    </div>
  </section>;
}

function ElectricityReadings({ readings, imported, prices }: { prices:Dashboard['prices']; readings: Dashboard['electricityReadings']; imported: Dashboard['eonReadings'] }) {
  function intervalDetails(points:{time:number;value:number}[],time:number,value:number) {
    const current=points.filter(p=>p.time===time);
    const before=points.filter(p=>p.time<time).sort((a,b)=>b.time-a.time)[0];
    if (!before || current.some(p=>p.value!==value) || points.some(p=>p.time===before.time && p.value!==before.value)) return 'No comparable prior reading';
    const delta=value-before.value;
    const cost=meterCost(prices??{},'electricity',before.time,time,delta);
    return cost===undefined?'No comparable prior reading':'+'+meterAmount.format(delta)+' kWh · ≈ '+money(cost);
  }
  return <section className="panel manual-water" aria-labelledby="electricity-title">
    <h2 id="electricity-title">Electricity meter readings</h2>
    {imported.length > 0 && <div className="table-scroll"><table aria-label="Readings imported from E.ON">
      <thead><tr><th scope="col">E.ON reading date</th><th scope="col">Meter total (kWh)</th><th scope="col">Change since previous · est. cost</th><th scope="col">Reason</th></tr></thead>
      <tbody>{imported.map((row) => <tr key={JSON.stringify([row.meter, row.date, row.kwh, row.reason])}>
        <td><time dateTime={row.date}>{eonDate.format(new Date(row.date))}</time></td><td>{meterAmount.format(row.kwh)}</td><td>{intervalDetails(imported.filter(p=>p.meter===row.meter).map(p=>({time:berlinMidnight(p.date),value:p.kwh})),berlinMidnight(row.date),row.kwh)}</td><td>{row.reason}</td>
      </tr>)}</tbody>
    </table></div>}
    <div className="actions"><EonLink url={eonMeterUrl}>Enter Zählerstand on E.ON</EonLink></div>
    {readings.length > 0 && <div className="table-scroll"><table aria-label="Recent electricity meter readings">
      <thead><tr><th scope="col">Recorded</th><th scope="col">Meter total (kWh)</th><th scope="col">Change since previous · est. cost</th></tr></thead>
      <tbody>{readings.map((row) => <tr key={row.id}><td><time dateTime={new Date(row.recordedAt).toISOString()}>{when(row.recordedAt)}</time></td><td>{meterAmount.format(row.kwh)}</td><td>{intervalDetails(readings.map(p=>({time:p.recordedAt,value:p.kwh})),row.recordedAt,row.kwh)}</td></tr>)}</tbody>
    </table></div>}
  </section>;
}

function Benchmarks({readings}: {readings:Reading[]}) {
  const price = useReadingPrice();
  const usage = readings.filter(r => r.role === 'usage');
  const cards = [{ metric: 'heat', label: 'Heating', icon: 'heat' }, { metric: 'hotWater', label: 'Hot water', icon: 'water' }, { metric: 'coldWater', label: 'Cold water', icon: 'water' }] as const;
  return <div className="metrics">{cards.map(({ metric, label, icon }) => {
    const values = usage.filter((r) => r.metric === metric);
    const row = values[0];
    const previous = row && values.find((r) => r.period === offsetMonth(row.period, -12) && seriesIdentity(r) === seriesIdentity(row));
    const pair = buildingPair(readings, metric, row?.period);
    return <section className={`panel glance ${metric}`} key={metric}>
      <header><span className={`icon-tile ${metric === 'heat' ? 'amber' : 'aqua'}`}><Icon name={icon} /></span><h2>{label}</h2></header>
      <p className="metric-value">{row ? amount.format(row.value) : '—'} {row && <small>{row.unit}</small>}</p>
      {row && <small className="cost">{price(row)}</small>}<p className="metric-note">{row ? fmtMonth(row.period) : 'Awaiting published usage'}</p>
      {row && previous && <p className="annual-change">{difference(row.value, previous.value, row.unit)} ({price({...row,value:Math.abs(row.value-previous.value)})}) vs {fmtMonth(previous.period)}</p>}
      {pair ? <div className="benchmark">
        <strong>{difference(pair.own.value, pair.average.value, pair.own.unit)} vs building</strong>
        <p className="metric-note">{fmtMonth(pair.own.period)}{pair.weatherAdjusted && ' · weather-adjusted'}</p>
        {([[pair.own, 'Your home'], [pair.average, 'Building avg.']] as const).map(([item, name]) => {
          const reading = item;
          const maximum = Math.max(0, pair.own.value, pair.average.value);
          return <div className="bar-line" key={String(name)}><div><span>{name}{reading.role === 'estimate' && ' (estimate)'}</span><b>{amount.format(reading.value)} {reading.unit} <small>{price(reading)}</small></b></div>
            <div className="bar-track" aria-hidden="true"><i style={{width: maximum ? Math.max(0, reading.value) / maximum * 100 + '%' : '0%'}} /></div></div>;
        })}
      </div> : <p className="benchmark metric-note">Building comparison unavailable for this month</p>}
    </section>;
  })}</div>;
}

function Consumption({dashboard, route}: {dashboard:Dashboard;route:string}) {
  const [selected, setSelected] = useState('');
  const scope = dashboard.scopes.find(item => item.id === selected) ?? dashboard.scopes[0];
  const readings = dashboard.readings.filter(row => !scope || row.scope === scope.id);
  const trends = route.split('/')[0] === 'trends';
  const sections: [string,string][] = [['trends','Heat & water'],['trends/electricity','Electricity'],['trends/compare','Building comparison'],['trends/monthly','Monthly detail']];
  const section = sections.find(([path])=>path===route)?.[0] ?? 'trends';
  return <><header className="page-heading"><div>{dashboard.scopes.length>1 ?
    <select aria-label="Home" value={scope?.id} onChange={event=>setSelected(event.target.value)}>{dashboard.scopes.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select>
    : <p className="section-label">{scope?.label ?? 'Your home'}</p>}
    <h1>{trends?'Consumption trends':'Usage overview'}</h1>
    <p>{trends?'Explore the published readings and estimates behind your overview.':''}</p></div>
    <a href="#settings" className="sync-link" aria-label="View connection status"><SyncBadge sync={dashboard.sync}/></a></header>
    {trends ? <><Sections items={sections} active={section}/>{section==='trends' ? <Chart key={scope?.id} data={readings}/> :
    section==='trends/electricity'? <><Power dashboard={dashboard} detail/><EonBalance dashboard={dashboard}/></> : section==='trends/compare'? <Benchmarks readings={readings}/> : readings.length ? <ReadingExplorer data={readings}/> : <p className="empty">Monthly detail will appear after the first readings arrive.</p>}</> :
    <CostOverview key={scope?.id} dashboard={dashboard} readings={readings}/>}</>;
}

function Meters({dashboard,route,onSave}: {dashboard:Dashboard;route:string;onSave:()=>void}) {
  const electricity = route === 'meters/electricity';
  return <><header className="page-heading"><div><h1>Meter log</h1><p>Record a meter total or look up a previous reading.</p></div></header>
    <Sections active={electricity?'meters/electricity':'meters'} items={ [['meters','Water'],['meters/electricity','Electricity']] }/>
    {electricity ? <ElectricityReadings prices={dashboard.prices} readings={dashboard.electricityReadings} imported={dashboard.eonReadings}/> : <ManualWaterReadings readings={dashboard.manualWaterReadings} onSave={onSave}/>}</>;
}

function Activity({ dashboard,route }: { dashboard: Dashboard;route:string }) {
  const section = ['activity/recaps','activity/alerts'].includes(route)?route:'activity';
  const notices = dashboard.notices.filter(row => section==='activity' || (section==='activity/recaps') === (row.kind==='weekly' || row.kind==='monthly'));
  return <><header className="page-heading"><div><h1>Reports &amp; alerts</h1><p>Usage reports, unusual readings, and connection updates.</p></div></header><Sections active={section} items={ [['activity','All updates'],['activity/recaps','Recaps'],['activity/alerts','Alerts']] }/><section className="panel activity" aria-label="Reports and alerts">{notices.length ? notices.map((notice) => <article key={notice.id}><span className="icon-tile aqua"><Icon name={notice.kind === 'anomaly' ? 'activity' : notice.kind === 'sync' ? 'clock' : 'bell'} /></span><div><h2>{notice.title}</h2><p>{pricedNotice(dashboard.prices??{},notice)}</p><time dateTime={new Date(notice.createdAt).toISOString()}>{when(notice.createdAt)}</time></div></article>) : <p className="empty">No updates in this view yet.</p>}</section></>;
}

function Settings({ dashboard, onSignOut, refresh }: { dashboard: Dashboard; onSignOut: () => void; refresh: () => void }) {
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [sub, setSub] = useState<PushSubscription | null>(null);
  useEffect(() => { navigator.serviceWorker?.getRegistration().then((reg) => reg?.pushManager?.getSubscription()).then((current) => setSub(current ?? null)).catch(() => {}); }, []);
  const supportsPush = 'PushManager' in window && 'serviceWorker' in navigator && 'Notification' in window;
  async function action(run: () => Promise<void>) {
    setBusy(true); setFeedback('');
    try { await run(); } catch (e) { setFeedback(message(e)); }
    finally { setBusy(false); }
  }
  async function togglePush() {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    if (sub) {
      await api('push', 'DELETE', { endpoint: sub.endpoint });
      await sub.unsubscribe(); setSub(null); setFeedback('Notifications are off for this device.'); return;
    }
    if (await Notification.requestPermission() !== 'granted') throw new Error('Allow notifications in your device settings to continue.');
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: dashboard.pushKey });
    try { await api('push', 'POST', subscription.toJSON()); }
    catch (e) { await subscription.unsubscribe(); throw e; }
    setSub(subscription); setFeedback('Notifications are on for this device.');
  }
  return <><header className="page-heading"><div><h1>Settings</h1><p>Manage your source connection, alerts and passkeys.</p></div></header><div className="settings-grid">
    <section className="panel settings-panel"><header className="section-header"><div><h2>Source connection</h2><p>BRUNATA-METRONA Köln</p></div><SyncBadge sync={dashboard.sync} /></header><dl><div><dt>Last successful check</dt><dd>{when(dashboard.sync.lastSuccess)}</dd></div><div><dt>Last attempt</dt><dd>{when(dashboard.sync.lastAttempt)}</dd></div><div><dt>Next check</dt><dd>{when(dashboard.sync.nextAttempt)}</dd></div><div><dt>Chart snapshots kept</dt><dd>{dashboard.sync.snapshots}</dd></div></dl>{dashboard.sync.issue && <p className="error">{dashboard.sync.issue}</p>}<a className="secondary button" href="/api/export">Download archive</a></section>
    <EonConnection refresh={refresh} />
    <section className="panel settings-panel"><span className="icon-tile aqua"><Icon name="bell" /></span><h2>Notifications</h2><p>Get weekly recaps, monthly usage reports, and alerts for unusual usage or a sync problem.</p><div className="actions"><button className="secondary" disabled={!supportsPush || busy} onClick={() => void action(togglePush)}>{sub ? 'Turn off on this device' : 'Enable on this device'}</button>{sub && <button className="secondary" disabled={busy} onClick={() => void action(async () => { await api('push/test', 'POST', { endpoint: sub.endpoint }); setFeedback('A test notification is queued.'); })}>Send test</button>}</div>{!supportsPush && <p className="muted">On iPhone or iPad, add the app to your Home Screen and open it there to enable push.</p>}</section>
    <section className="panel settings-panel"><span className="icon-tile aqua"><Icon name="lock" /></span><h2>Passkeys</h2><p>Add a second passkey so you retain access if you lose a device.</p><div className="actions"><button className="secondary" disabled={busy} onClick={() => void action(async () => { await addPasskey(); setFeedback('Passkey added.'); })}>Add passkey</button><button className="secondary" disabled={busy} onClick={() => void action(async () => { await api('sign-out', 'POST'); onSignOut(); })}>Sign out</button></div></section>
    {feedback && <p role="status" className="feedback">{feedback}</p>}
  </div></>;
}

function App() {
  const [session, setSession] = useState<{ signedIn: boolean; needsSetup: boolean }>();
  const [dashboard, setDashboard] = useState<Dashboard>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [route, setRoute] = useState(currentRoute);
  const page = route.split('/')[0];
  const view: View = Object.hasOwn(viewNames, page) ? page as View : 'overview';
  useEffect(() => {
    document.title = viewNames[view] + ' · Heat & Water';
    window.scrollTo(0,0);
  }, [route, view]);
  const locked = () => { setDashboard(undefined); setSession({ signedIn: false, needsSetup: false }); };
  useEffect(() => { let active = true; api<{ signedIn: boolean; needsSetup: boolean }>('session').then((result) => { if (active) setSession(result); }).catch((e) => { if (active) setError(message(e)); }); return () => { active = false; }; }, [reload]);
  useEffect(() => {
    if (!session?.signedIn) return;
    let active = true;
    function refresh() { api<Dashboard>('dashboard').then((data) => { if (active) { setDashboard(data); setError(''); } }).catch((e) => { if (active) { if (e instanceof HttpError && e.status === 401) locked(); else setError(message(e)); } }); }
    const focus = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh();
    const timer = setInterval(focus, 90_000);
    document.addEventListener('visibilitychange', focus);
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', focus); };
  }, [session?.signedIn, reload]);
  useEffect(() => {
    const navigate = () => setRoute(currentRoute());
    const notification = (event: MessageEvent) => { if (event.data === 'activity') location.hash = 'activity'; };
    window.addEventListener('hashchange', navigate);
    if (import.meta.env.PROD) void navigator.serviceWorker?.register('/sw.js').catch(() => {});
    navigator.serviceWorker?.addEventListener('message', notification);
    return () => { window.removeEventListener('hashchange', navigate); navigator.serviceWorker?.removeEventListener('message', notification); };
  }, []);
  if (session && !session.signedIn) return <Login needsSetup={session.needsSetup} onSignIn={() => setSession({ signedIn: true, needsSetup: false })} />;
  const retry = () => { setError(''); setReload((value) => value + 1); };
  if (!dashboard) return <main className="entry"><Brand /><section className="panel entry-card"><p role="status">{error || 'Loading your dashboard…'}</p>{error && <button className="secondary" onClick={retry}>Try again</button>}</section></main>;
  return <Pricing.Provider value={dashboard.prices ?? {}}><div className="shell"><a className="skip" href="#main-content" onClick={event=>{event.preventDefault();document.getElementById('main-content')?.focus();}}>Skip to content</a>
    <header className="mast"><div className="mast-inner"><a className="home-link" href="#overview" aria-label="Heat and Water home"><Brand/></a>
    <nav className="main-nav" aria-label="Main navigation">{Object.entries(viewNames).map(([id,label])=><a href={'#'+id} key={id} aria-current={view===id?'page':undefined}><Icon name={id}/>{label}</a>)}</nav></div></header>
    <main className="workspace" id="main-content" tabIndex={-1}>{error && <p className="error" role="alert">{error} <button className="secondary" onClick={retry}>Try again</button></p>}{(view === 'overview' || view === 'trends') ? <Consumption dashboard={dashboard} route={route} /> : view === 'meters' ? <Meters dashboard={dashboard} route={route} onSave={retry}/> : view === 'activity' ? <Activity dashboard={dashboard} route={route} /> : <Settings dashboard={dashboard} onSignOut={locked} refresh={retry} />}<PriceNotes/></main></div></Pricing.Provider>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
