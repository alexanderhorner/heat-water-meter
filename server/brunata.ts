import { load } from 'cheerio';
import { CookieJar } from 'tough-cookie';
import { z } from 'zod';
import { getSetting, setSetting } from './db.ts';
import type { Capture, DB } from './db.ts';
import type { Metric, Reading } from '../src/model.ts';

const origin = 'https://online.brunata-koeln.de';
const area = '/legacy/Uvi/Nutzer/';
const scope = 'residence';
const chartSelector = 'script[type="text/plain"][id^="chart-data-"]';
const month = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', timeZone: 'Europe/Berlin' });
const chartSchema = z.object({
  series: z.array(z.object({ name: z.string(), valueType: z.string().min(1), data: z.array(z.object({ x: z.number().optional(), y: z.number().nullable().optional(), isHochrechnung: z.boolean().optional() }).nullable()).optional() })).min(1),
}).passthrough();

export class PortalError extends Error {
  readonly issue: string;
  readonly pause: boolean;
  readonly wait: number;
  constructor(issue: string, pause = false, wait = 0) {
    super(issue);
    this.issue = issue;
    this.pause = pause;
    this.wait = wait;
  }
}

export function decodeCharts(html: string) {
  const $ = load(html);
  const scripts = $(chartSelector).toArray();
  if (!scripts.length) throw new PortalError('chart_format_changed');
  return scripts.map((script) => {
    const source = $(script).text().trim();
    try {
      // Callback names are the only non-JSON chart values supported here. Keep them as data.
      const plain = source.replace(/("(?:[^"\\]|\\.)*")|(:\s*)(uvi\.[A-Za-z]+)(?=\s*[,}])/g, (_match, quoted: string | undefined, prefix: string, callback: string) => quoted ?? `${prefix}${JSON.stringify(callback)}`);
      return { chart: chartSchema.parse(JSON.parse(plain)), raw: source };
    } catch { throw new PortalError('chart_format_changed'); }
  });
}

export function chartReadings(chart: ReturnType<typeof decodeCharts>[number]['chart'], metric: Metric, label: string, mode: 'monthly' | 'building' | 'weather' | 'weather-building') {
  const readings: Reading[] = [];
  chart.series.forEach((series) => {
    const building = mode.endsWith('building');
    const average = building && /durchschnitt/i.test(series.name);
    const seriesKey = building ? `${mode}-${average ? 'average' : 'own'}` : mode;
    const seriesLabel = building ? `${label} · ${average ? 'building average' : 'your home'}${mode === 'weather-building' ? ' · weather-adjusted' : ''}` : mode === 'weather' ? `${label} · weather-adjusted` : label;
    for (const point of series.data ?? []) {
      if (!point || typeof point.y !== 'number') continue;
      if (typeof point.x !== 'number' || point.x < Date.UTC(2000, 0, 1) || point.x > Date.UTC(2100, 0, 1)) throw new PortalError('chart_format_changed');
      const forecast = point.isHochrechnung === true;
      readings.push({ scope, series: `${metric}:${seriesKey}${forecast ? ':estimate' : ''}`, label: forecast ? `${seriesLabel} · BRUNATA estimate` : seriesLabel, metric, period: month.format(point.x), unit: series.valueType.trim(), value: point.y, role: forecast ? 'estimate' : mode === 'monthly' ? 'usage' : 'comparison' });
    }
  });
  return readings;
}

async function limitedText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new PortalError('portal_empty_response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) throw new PortalError('portal_response_too_large');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readBrunata(db: DB, credentials: { username: string; password: string }): Promise<Capture> {
  const saved = getSetting(db, 'provider_session');
  const jar = saved ? CookieJar.deserializeSync(JSON.parse(saved)) : new CookieJar();
  let budget = 20;
  async function request(path: string, init: RequestInit = {}) {
    if (!budget--) throw new PortalError('portal_request_budget');
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new PortalError('unexpected_redirect', true);
    const headers = new Headers(init.headers);
    headers.set('Cookie', jar.getCookieStringSync(url.href));
    const response = await fetch(url, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    for (const cookie of response.headers.getSetCookie()) jar.setCookieSync(cookie, url.href, { ignoreError: true });
    if (response.status === 429) {
      const retry = response.headers.get('retry-after');
      const wait = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - Date.now() : 0;
      await response.body?.cancel();
      throw new PortalError('portal_rate_limit', false, Math.max(24 * 3_600_000, wait || 0));
    }
    if (response.status === 403) { await response.body?.cancel(); throw new PortalError('portal_access_blocked', true); }
    if (response.status >= 500) { await response.body?.cancel(); throw new PortalError('portal_unavailable'); }
    return response;
  }
  async function page(path: string, ajax = false) {
    const res = await request(path, ajax ? { headers: { 'X-Requested-With': 'XMLHttpRequest' } } : {});
    if (!res.ok) { await res.body?.cancel(); throw new PortalError('portal_page_unavailable'); }
    return limitedText(res);
  }

  let response = await request(`${area}Index`);
  if (response.status === 401 || (response.status >= 300 && response.status < 400 && /\/login/i.test(response.headers.get('location') ?? ''))) {
    await response.body?.cancel();
    const login = '/legacy/login?returnUrl=/dashboard';
    const $ = load(await page(login));
    const csrf = $('input[name="__RequestVerificationToken"]').attr('value');
    const attempts = $('#authentication').attr('faildattempts');
    if (!csrf || attempts !== '0') throw new PortalError('portal_login_challenge', true);
    const submitted = await request('/legacy/Account/Login', {
      method: 'POST', headers: { Origin: origin, Referer: `${origin}${login}` },
      body: new URLSearchParams({ Username: credentials.username, Password: credentials.password, CaptchaInputText: '', CaptchaDeText: '', returnUrl: '/dashboard', __RequestVerificationToken: csrf }),
    });
    const location = new URL(submitted.headers.get('location') || '/', origin);
    await submitted.body?.cancel();
    if (submitted.status !== 302 || location.origin !== origin || !/^\/(?:legacy\/)?Nutzer\/Nutzeinheiten\/?$/i.test(location.pathname)) throw new PortalError('portal_login_rejected', true);
    // The public SPA loads before the legacy resident landing page initializes chart access.
    if (!location.pathname.startsWith('/legacy/')) await page(location.href);
    const landing = await request('/legacy/Nutzer/Nutzeinheiten');
    const resident = new URL(landing.headers.get('location') || '/', origin);
    await landing.body?.cancel();
    if (landing.status !== 302 || resident.origin !== origin || resident.pathname.toLowerCase() !== `${area}Index`.toLowerCase()) throw new PortalError('portal_resident_access_failed', true);
    response = await request(resident.href);
  }
  if (!response.ok) { await response.body?.cancel(); throw new PortalError('portal_overview_unavailable'); }
  const overview = await limitedText(response);
  const $ = load(overview);
  if ($('#authentication').length) throw new PortalError('portal_login_rejected', true);
  if ($('#nutzer-index').length) setSetting(db, 'provider_session', JSON.stringify(jar.serializeSync()));
  const capture: Capture = { scopes: [{ id: scope, label: 'Home' }], readings: [], snapshots: [] };
  const record = (source: string, html: string, metric?: Metric, label?: string, mode?: Parameters<typeof chartReadings>[3]) => {
    const charts = decodeCharts(html);
    capture.snapshots.push(...charts.map(({ raw }, index) => ({ source: `${source}/${index + 1}`, text: raw })));
    if (metric && label && mode) for (const { chart } of charts) capture.readings.push(...chartReadings(chart, metric, label, mode));
  };
  record('overview', overview);
  const mediums = new Set($('[data-medium]').map((_, node) => $(node).attr('data-medium')).get());
  const overviewCharts = decodeCharts(overview).length;
  if (!mediums.size || overviewCharts < mediums.size) throw new PortalError('portal_mediums_changed');
  const weatherToggle = $('#Witterungsbereinigt_Value');
  if (weatherToggle.length && mediums.has('Heizung')) {
    const params = new URLSearchParams({ witterungsbereinigt: 'true', einzug: $('#nutzerEinzug').val()?.toString() ?? '', auszug: $('#nutzerAuszug').val()?.toString() ?? '' });
    record('overview/weather', await page(`${area}Index?${params}`, true));
  }
  for (const medium of mediums) {
    if (!medium) continue;
    const meta = { Heizung: ['heat', 'Heating'], Warmwasser: ['hotWater', 'Hot water'], Kaltwasser: ['coldWater', 'Cold water'] } as const;
    const [metric, label] = meta[medium as keyof typeof meta] ?? ['other', medium];
    const sections = [['MonthCompare', 'monthly'], ['LiegenschaftCompare', 'building']] as const;
    for (const [route, mode] of sections) {
      const query = new URLSearchParams({ mediumType: medium });
      const detail = await page(`${area}${route}?${query}`);
      record(`${route}/${medium}`, detail, metric, label, mode);
      const options = load(detail);
      if (medium === 'Heizung' && options('#Witterungsbereinigt_Value').length) {
        query.set('witterungsbereinigt', 'true');
        query.set('chartType', 'Column');
        query.set('nutzergruppennummer', options('#Nutzergruppe').val()?.toString() ?? '0');
        record(`${route}/${medium}/weather`, await page(`${area}${route}?${query}`, true), metric, label, mode === 'monthly' ? 'weather' : 'weather-building');
      }
    }
  }
  if (!capture.readings.length) throw new PortalError('portal_no_readings');
  const readings = new Map<string, Reading>();
  for (const row of capture.readings) {
    const key = `${row.scope}\0${row.series}\0${row.period}\0${row.unit}`;
    const existing = readings.get(key);
    if (existing && existing.value !== row.value) throw new PortalError('portal_conflicting_readings');
    readings.set(key, row);
  }
  capture.readings = [...readings.values()];
  setSetting(db, 'provider_session', JSON.stringify(jar.serializeSync()));
  return capture;
}
