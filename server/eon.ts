import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { digest, getSetting, setSetting, transaction } from './db.ts';
import type { DB } from './db.ts';
import type { EonSchedule } from '../src/model.ts';

const meterUrl = new URL('https://www.eon.de/de/meineonda/mein-zaehlerstand.html');
const authOrigin = 'https://auth.eon.de';
const hour = 60 * 60_000;
const codeLifetime = 5 * 60_000;
const readingPattern = /am\s+(\d{2})\.(\d{2})\.(\d{4})\s+abgelesen\s+Zählerstand:\s*([\d.,]+)\s*kWh\s+Ablesegrund:\s*([^\r\n]+)/gi;

export function parseEonReadings(text: string) {
  const meterSections = [...text.matchAll(/Zählernummer:\s*([^\r\n]+)/gi)];
  const rows = meterSections.flatMap((section, index) => {
    const meter = digest(section[1].trim());
    const body = text.slice(section.index + section[0].length, meterSections[index + 1]?.index);
    return [...body.matchAll(readingPattern)].map(([, day, month, year, total, reason]) => {
      const date = `${year}-${month}-${day}`;
      const kwh = Number(total.replaceAll('.', '').replace(',', '.'));
      if (!Number.isFinite(kwh) || new Date(date).toISOString().slice(0, 10) !== date) {
        throw new Error('Invalid E.ON reading.');
      }
      return { meter, date, kwh, reason: reason.trim() };
    });
  });
  if (!rows.length) throw new Error('No E.ON readings were recognized.');
  return rows;
}

// Accept only explicit incoming payments from a dated transaction table.
export function postedPayments(table: string[][]) {
  const rows = table.flatMap(cells => {
    if (!cells.some(cell => /^(zahlungseingang|erhaltene zahlung|eingegangene zahlung)$/i.test(cell))) return [];
    const date = cells.find(cell => /^\d{2}\.\d{2}\.\d{4}$/.test(cell));
    const amount = cells.find(cell => /^\+?[\d.]+,\d{2}\s*(€|EUR)$/.test(cell));
    if (!date || !amount) throw new Error('Unrecognized E.ON payment format.');
    const iso = date.split('.').reverse().join('-');
    const cents = Number(amount.replace(/[^\d]/g,''));
    if (new Date(iso).toISOString().slice(0,10)!==iso || !Number.isSafeInteger(cents)) throw new Error('Invalid E.ON payment.');
    return [{date:iso,cents}];
  });
  return rows.length ? rows : undefined;
}

export function scheduledPayments(text: string) {
  const rows = [...text.matchAll(/am\s+(\d{2})\.(\d{2})\.(\d{4})\s+fällig\s+Betrag:\s*([\d.]+),(\d{2})\s*€/gi)]
    .map(([,day,month,year,euros,cents])=>({
      date: year+'-'+month+'-'+day,
      cents: Number(euros.replaceAll('.',''))*100+Number(cents),
    }));
  if (!rows.length || rows.some(row=>!Number.isSafeInteger(row.cents) ||
      new Date(row.date).toISOString().slice(0,10)!==row.date)) throw new Error('Unrecognized E.ON installment schedule.');
  const byDate = new Map<string, number>();
  for (const {date, cents} of rows) {
    if (byDate.has(date) && byDate.get(date)!==cents) throw new Error('Conflicting E.ON installments.');
    byDate.set(date, cents);
  }
  return [...byDate].map(([date,cents])=>({date,cents}));
}

export function monthlyInstallment(text: string): EonSchedule['monthly'] {
  const amounts = [...text.matchAll(/^Aktueller Abschlag:[^\S\r\n]*([\d.]+)(?:,(\d{2}))?\s*€/gim)];
  const dates = [...text.matchAll(/^Fälligkeit:\s*Jeden\s+(\d{1,2})\.\s+eines Monats/gim)];
  if (amounts.length!==1 || dates.length!==1) return;
  const [, euros, fraction = '00'] = amounts[0];
  const cents = Number(euros.replaceAll('.',''))*100+Number(fraction);
  const day = Number(dates[0][1]);
  if (Number.isSafeInteger(cents) && day>=1 && day<=31) return {day,cents};
}

class SignInRequired extends Error {}
class SecurityCheckRequired extends Error {}

type Session = { browser: Browser; context: BrowserContext; page: Page };
type Pending = Session & { expires: number; timer: NodeJS.Timeout };

export function startEon(db: DB, dataDir: string) {
  const executablePath = process.env.METER_EON_BROWSER;
  const file = join(dataDir, 'eon-session.json');
  let pending: Pending | undefined;
  let active: Promise<unknown> | undefined;
  let stopping = false;

  async function closePending() {
    const session = pending;
    if (!session) return;
    pending = undefined;
    clearTimeout(session.timer);
    await session.browser.close();
  }

  function run<T>(action: () => Promise<T>): Promise<T> {
    if (active || stopping) throw new Error('An E.ON operation is already running.');
    const task = action().finally(() => { active = undefined; });
    active = task;
    return task;
  }

  async function open(state?: Awaited<ReturnType<BrowserContext['storageState']>>): Promise<Session> {
    if (!executablePath) throw new Error('The E.ON browser is unavailable.');
    const browser = await chromium.launch({ executablePath, headless: false, timeout: 15_000 });
    try {
      const context = await browser.newContext({ locale: 'de-DE', timezoneId: 'Europe/Berlin', storageState: state });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const response = await page.goto(meterUrl.href, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      if (await response?.headerValue('cf-mitigated') === 'challenge') {
        throw new Error('E.ON asked for a browser security check.');
      }
      return { browser, context, page };
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  async function openPaymentPage(page: Page, target: URL) {
    const response = await page.goto(target.href,{waitUntil:'domcontentloaded'});
    if (new URL(page.url()).origin===authOrigin) throw new SignInRequired();
    if (await response?.headerValue('cf-mitigated')==='challenge') throw new SecurityCheckRequired('E.ON asked for a browser security check.');
    return response?.ok() && new URL(page.url()).origin===target.origin;
  }

  async function collectSchedule(page:Page, meter:string) {
    const target = new URL('/de/meineonda/mein-abschlag.html',meterUrl);
    if (!await openPaymentPage(page,target)) return;
    await page.getByText(/^Aktueller Abschlag:/).first().waitFor();
    await page.getByText(/^am\s+\d{2}\.\d{2}\.\d{4}\s+fällig$/i).first().waitFor();
    const collapsed = await page.locator('body').innerText();
    const more = page.getByText(/^(?:(?:mehr|alle)(?: (?:anzeigen|(?:Abschläge|Zahlungen|Termine) (?:anzeigen|einblenden)))?|Weitere (?:Abschläge|Zahlungen|Termine)(?: anzeigen)?)$/i).filter({visible:true});
    const collapsedRows = scheduledPayments(collapsed);
    let body = collapsed;
    if (await more.count()===1) {
      await more.click();
      await page.waitForFunction(count =>
        [...document.body.innerText.matchAll(/am\s+\d{2}\.\d{2}\.\d{4}\s+fällig/gi)].length > count,
      collapsedRows.length);
      body = await page.locator('body').innerText();
    }
    const meters = [...body.matchAll(/Zählernummer:\s*([^\r\n]+)/gi)];
    if (meters.length!==1 || digest(meters[0][1].trim())!==meter) return;
    const rows = scheduledPayments(body);
    const through = new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(Date.now());
    const historyExpanded = rows.some(row=>row.date<through && !collapsedRows.some(visible=>visible.date===row.date));
    const previous = JSON.parse(getSetting(db,'eon_schedule')??'null') as EonSchedule|null;
    const retained = previous?.meter===meter ? previous.rows.filter(row=>row.date<=through) : [];
    const byDate = new Map([...retained,...rows].map(row=>[row.date,row]));
    const schedule: EonSchedule = {
      through, rows:[...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date)), meter,
      monthly:monthlyInstallment(body),
      historyExpanded: historyExpanded || (previous?.meter===meter && previous.historyExpanded===true),
    };
    setSetting(db,'eon_schedule',JSON.stringify(schedule));
  }

  async function paymentHistoryTarget(page:Page) {
    const link = page.getByRole('link',{name:/^(Zahlungsvorgänge|Zahlungshistorie|Meine Zahlungen)$/i});
    if (await link.count()!==1) return;
    const target = new URL(await link.getAttribute('href') ?? '',page.url());
    if (target.origin!==meterUrl.origin || target.pathname===meterUrl.pathname || !target.pathname.startsWith('/de/meineonda/')) return;
    return target;
  }

  async function collectPayments(page:Page,target:URL) {
    if (!await openPaymentPage(page,target)) return;
    const table = page.getByRole('table');
    try { await table.first().waitFor({timeout:5000}); } catch { return; }
    if (await table.count()!==1 || await page.getByRole('button',{name:/mehr anzeigen|weiter|nächste/i}).count()) return;
    const cells = await table.getByRole('row').evaluateAll(rows=>rows.map(row=>Array.from(row.querySelectorAll('td,[role=cell]'),cell=>cell.textContent?.trim()??'')));
    const rows = postedPayments(cells);
    if (rows) {
      const through = new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(Date.now());
      const previous = JSON.parse(getSetting(db,'eon_payments')??'null') as {rows:typeof rows}|null;
      if (previous && previous.rows.some(old=>!rows.some(row=>row.date===old.date && row.cents===old.cents))) return;
      setSetting(db,'eon_payments',JSON.stringify({through,rows}));
    }
  }

  async function collect({ context, page }: Session) {
    await page.waitForURL((url) => url.origin === meterUrl.origin && url.pathname === meterUrl.pathname, { timeout: 20_000 });
    await page.waitForFunction(() => document.body.innerText.includes('Ablesegrund:'), { }, { timeout: 15_000 });
    const rows = parseEonReadings(await page.locator('body').innerText());
    const state = await context.storageState({ indexedDB: true });
    const upsert = db.prepare(`INSERT INTO eon_readings (meter, reading_date, kwh, reason) VALUES (?,?,?,?)
      ON CONFLICT (meter, reading_date, kwh, reason) DO NOTHING`);
    transaction(db, () => {
      for (const { meter, date, kwh, reason } of rows) upsert.run(meter, date, kwh, reason);
      setSetting(db, 'eon_last_success', String(Date.now()));
      setSetting(db, 'eon_next_sync', String(Date.now() + 24 * hour));
      setSetting(db, 'eon_issue', '');
    });
    writeFileSync(file + '.new', JSON.stringify(state), { mode: 0o600 });
    renameSync(file + '.new', file);
    if (new Set(rows.map(row=>row.meter)).size===1) {
      const historyLink = await paymentHistoryTarget(page);
      const imports = [() => collectSchedule(page,rows[0].meter)];
      if (historyLink) imports.push(() => collectPayments(page,historyLink));
      for (const refresh of imports) {
        try {
          await refresh();
        } catch (error) {
          if (error instanceof SignInRequired || error instanceof SecurityCheckRequired) throw error;
          console.warn('E.ON payment information could not be fully refreshed.');
        }
      }
    }
  }

  function status() {
    return {
      enabled: Boolean(executablePath),
      connected: existsSync(file) && getSetting(db, 'eon_issue') !== 'renew',
      codePending: Boolean(pending && pending.expires > Date.now()),
      busy: Boolean(active),
      lastSuccess: Number(getSetting(db, 'eon_last_success')) || null,
      issue: getSetting(db, 'eon_issue') || null,
    };
  }

  const connect = (email: string, password: string) => run(async () => {
    await closePending();
    const session = await open();
    const { browser, page } = session;
    try {
      const emailInput = page.locator('#username');
      await emailInput.waitFor();
      if (new URL(page.url()).origin !== authOrigin) throw new Error('Unrecognized E.ON sign-in page.');
      const reject = page.getByRole('button', { name: 'Ich bin nicht einverstanden', exact: true });
      if (await reject.isVisible()) await reject.click();
      await emailInput.fill(email);
      const submit = page.getByRole('button', { name: 'Anmelden', exact: true });
      await submit.click();
      const passwordInput = page.locator('input[type=password]:visible');
      await passwordInput.waitFor();
      if (new URL(page.url()).origin !== authOrigin) throw new Error('Unrecognized E.ON sign-in page.');
      await passwordInput.fill(password);
      await submit.click();
      await page.locator('input[name=code]:visible').or(page.getByText('Ablesegrund:', { exact: false }).first()).waitFor();
      if (new URL(page.url()).origin === authOrigin) {
        const expires = Date.now() + codeLifetime;
        const timer = setTimeout(() => {
          if (!active && pending?.expires === expires) void closePending().catch(() => {});
        }, codeLifetime);
        timer.unref();
        pending = { ...session, expires, timer };
      } else {
        await collect(session);
      }
    } finally {
      if (pending?.browser !== browser) await browser.close();
    }
  });

  const verify = (code: string) => run(async () => {
    const session = pending;
    if (!session || session.expires <= Date.now()) {
      await closePending();
      throw new Error('The E.ON code expired. Start sign-in again.');
    }
    const { page } = session;
    if (new URL(page.url()).origin !== authOrigin) throw new Error('Unrecognized E.ON verification page.');
    const field = page.locator('input:visible:not([type=checkbox])');
    let step = 'checking the verification form';
    try {
      if (await field.count() !== 1) throw new Error('Unexpected verification form');
      step = 'entering the code';
      await field.fill(code);
      step = 'remembering the device';
      const remember = page.locator('input[name=rememberBrowser]:visible').first();
      await remember.check({ timeout: 1_000 }).catch(() => {});
      step = 'submitting the code';
      await field.press('Enter');
      step = 'reading the account';
      await collect(session);
    } catch (error) {
      const kind = error instanceof Error ? error.name : 'Error';
      console.warn(`E.ON verification stopped while ${step} (${kind}).`);
      throw error;
    } finally {
      if (new URL(page.url()).origin !== authOrigin || Date.now() >= session.expires) await closePending();
    }
  });

  const sync = () => run(async () => {
    if (!status().connected || pending) throw new Error('Sign in to E.ON before syncing.');
    let session: Session | undefined;
    try {
      const state = JSON.parse(readFileSync(file, 'utf8'));
      session = await open(state);
      if (new URL(session.page.url()).origin === authOrigin) throw new SignInRequired();
      await collect(session);
    } catch (error) {
      const renew = error instanceof SignInRequired || (session && new URL(session.page.url()).origin === authOrigin);
      setSetting(db, 'eon_issue', renew ? 'renew' : 'retry');
      setSetting(db, 'eon_next_sync', String(Date.now() + 6 * hour));
      throw error;
    } finally {
      await session?.browser.close();
    }
  });

  const tick = () => {
    if (active || stopping) return;
    if (pending && pending.expires <= Date.now()) {
      void run(closePending).catch(() => {});
      return;
    }
    if (executablePath && !pending && status().connected && Number(getSetting(db, 'eon_next_sync') ?? 0) <= Date.now()) {
      void sync().catch(() => console.warn('E.ON background sync did not complete.'));
    }
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  return {
    status, connect, verify, sync,
    cancel: () => run(closePending),
    disconnect: () => run(async () => {
      await closePending();
      if (existsSync(file)) unlinkSync(file);
      if (existsSync(file + '.new')) unlinkSync(file + '.new');
      setSetting(db, 'eon_issue', '');
    }),
    stop: async () => {
      stopping = true;
      clearInterval(timer);
      await active?.catch(() => {});
      await closePending();
    },
  };
}
