import Fastify from 'fastify';
import cookies from '@fastify/cookie';
import staticFiles from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync, statfsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { authRoutes } from './auth.ts';
import { allReadings, electricityReadings, eonReadings, getSetting, manualWaterReadings, openDatabase, setSetting, transaction } from './db.ts';
import { pushKeys, subscriptionSchema } from './push.ts';
import { dataDir, databasePath } from './settings.ts';
import { startWorker, syncState } from './sync.ts';
import { startEon } from './eon.ts';
import type { Dashboard, Notice } from '../src/model.ts';

process.umask(0o077);
const port = z.coerce.number().int().min(1024).max(65535).parse(process.env.PORT ?? 8082);
const url = new URL(process.env.METER_ORIGIN ?? `http://localhost:${port}`);
if (url.href !== `${url.origin}/` || (url.protocol !== 'https:' && url.href !== `http://localhost:${port}/`)) throw new Error('METER_ORIGIN must be an HTTPS origin (or the local development URL).');
const origin = url.origin;
const db = openDatabase(databasePath);
const app = Fastify({ logger: false, bodyLimit: 32 * 1024, requestTimeout: 15_000 });
await app.register(cookies);
await app.register(rateLimit, { global: false });
app.addHook('onRequest', async (request, reply) => {
  if (request.headers.host !== url.host) return reply.code(421).send({ error: 'Use the configured site address.' });
  reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self'");
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (!request.url.startsWith('/assets/')) reply.header('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin !== origin) return reply.code(403).send({ error: 'This request must come from Heat & Water.' });
});
app.setErrorHandler((error, _request, reply) => {
  const status = (error as { statusCode?: number }).statusCode ?? 500;
  if (status >= 500) console.error('HTTP request failed.');
  return reply.code(status).send({ error: status >= 500 ? 'The server could not complete this request.' : status === 429 ? 'Too many requests. Try again shortly.' : 'Invalid request.' });
});

const owner = authRoutes(app, db, origin);
const privateRoute = { preHandler: owner };
const eon = startEon(db, dataDir);
const eonAction = { ...privateRoute, config: { rateLimit: { max: 4, timeWindow: '1 minute' } } };
app.get('/api/eon', privateRoute, async () => eon.status());
const eonLoginSetting = 'eon_encrypted_login';
const encryptedEonLogin = z.strictObject({
  credentialId: z.base64url().min(1).max(2048),
  iv: z.base64url().length(16),
  ciphertext: z.base64url().min(22).max(8192),
});
const forgetEonLogin = () => db.prepare('DELETE FROM settings WHERE key=?').run(eonLoginSetting);
app.get('/api/eon/login', privateRoute, async () => ({
  login: JSON.parse(getSetting(db, eonLoginSetting) ?? 'null'),
}));
app.put('/api/eon/login', eonAction, async (request, reply) => {
  const login = encryptedEonLogin.safeParse(request.body);
  if (!login.success || !db.prepare('SELECT 1 FROM credentials WHERE id=?').get(login.data.credentialId)) {
    return reply.code(400).send({ error: 'Use an enrolled passkey to save an encrypted E.ON login.' });
  }
  setSetting(db, eonLoginSetting, JSON.stringify(login.data));
  return { ok: true };
});
app.delete('/api/eon/login', eonAction, async () => {
  forgetEonLogin();
  return { ok: true };
});
const eonCredentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(512) });
app.post('/api/eon/connect', eonAction, async (request, reply) => {
  const credential = eonCredentials.safeParse(request.body);
  if (!credential.success) return reply.code(400).send({ error: 'Enter your E.ON email and password.' });
  if (!eon.status().enabled) return reply.code(503).send({ error: 'The VPS browser is unavailable.' });
  try {
    await eon.connect(credential.data.email, credential.data.password);
    return eon.status();
  } catch {
    return reply.code(409).send({ error: 'E.ON sign-in could not continue. Check your credentials or try again later.' });
  }
});
app.post('/api/eon/verify', eonAction, async (request, reply) => {
  const verification = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(request.body);
  if (!verification.success) return reply.code(400).send({ error: 'Enter the six-digit code from E.ON.' });
  try {
    await eon.verify(verification.data.code);
    return eon.status();
  } catch {
    const status = eon.status();
    return reply.code(409).send({ error: status.codePending ? 'E.ON could not verify this code. Check the latest email and try again.' : 'E.ON could not finish sign-in. Start again from Settings.' });
  }
});
app.post('/api/eon/sync', eonAction, async (_request, reply) => {
  try {
    await eon.sync();
    return eon.status();
  } catch {
    return reply.code(409).send({ error: eon.status().connected ? 'E.ON readings could not be refreshed. Try again later.' : 'Sign in to E.ON again to refresh readings.' });
  }
});
app.post('/api/eon/cancel', eonAction, async () => {
  await eon.cancel();
  return eon.status();
});
app.delete('/api/eon', eonAction, async () => {
  await eon.disconnect();
  forgetEonLogin();
  return eon.status();
});
app.get('/api/health', async (_request, reply) => {
  const disk = statfsSync(dataDir);
  const heartbeat = Number(getSetting(db, 'worker_heartbeat') ?? 0);
  const ok = Date.now() - heartbeat < 10 * 60_000 && disk.bavail * disk.bsize >= 96 * 1024 * 1024;
  return reply.code(ok ? 200 : 503).send({ ok });
});
const rate = z.number().finite().nonnegative();
const priceSchema = z.object({
  electricityBonus: rate.optional(),
  electricity: z.array(z.object({ from: z.iso.date(), until: z.iso.date().optional(), perKwh: rate, annualBase: rate, source:z.string() })).optional(),
  waterTariffs: z.array(z.object({from:z.iso.date(),until:z.iso.date().optional(),perM3:rate,source:z.string()})).optional(),
  water: z.object({ perM3:rate, source:z.string() }).optional(),
  heat: z.object({ perKwh:rate, source:z.string() }).optional(),
});
const priceFile = resolve(dataDir, 'prices.json');
function configuredPrices() {
  return existsSync(priceFile) ? priceSchema.parse(JSON.parse(readFileSync(priceFile,'utf8'))) : {};
}

app.get('/api/dashboard', privateRoute, async (): Promise<Dashboard> => {
  const readings = allReadings(db);
  const key = (r: typeof readings[number]) => [r.scope, r.series.replace(/:estimate$/, ''), r.period, r.unit].join('\0');
  const published = new Set(readings.filter((r) => r.role !== 'estimate').map(key));
  return {
    prices: configuredPrices(),
    eonSchedule: JSON.parse(getSetting(db, 'eon_schedule') ?? 'null') ?? undefined,
    eonPayments: JSON.parse(getSetting(db, 'eon_payments') ?? 'null') ?? undefined,
    readings: readings.filter((r) => r.role !== 'estimate' || !published.has(key(r))),
    electricityReadings: electricityReadings(db),
    eonReadings: eonReadings(db),
    manualWaterReadings: manualWaterReadings(db),
    notices: db.prepare('SELECT id,created_at AS createdAt,kind,title,body FROM notices ORDER BY created_at DESC LIMIT 60').all() as unknown as Notice[],
    scopes: db.prepare('SELECT id,label FROM scopes ORDER BY label').all() as Dashboard['scopes'],
    sync: syncState(db),
    pushKey: pushKeys(db).publicKey,
  };
});
const manualWaterSchema = z.object({
  submissionId: z.uuid().optional(),
  recordedAt: z.number().int().min(0).optional(),
  replaces: z.number().int().positive().optional(),
  hotWater: z.number().nonnegative().optional(),
  coldWater: z.number().nonnegative().optional(),
}).refine(({ hotWater, coldWater }) => hotWater !== undefined || coldWater !== undefined);
app.post('/api/manual-water-readings', privateRoute, async (request, reply) => {
  const parsed = manualWaterSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: 'Enter a valid, non-negative reading for at least one water meter.' });
  const { hotWater, coldWater, submissionId, recordedAt, replaces } = parsed.data;
  const now = Date.now();
  if (recordedAt !== undefined && recordedAt > now) return reply.code(400).send({error:'Enter a reading time in the past.'});
  const result = transaction(db, () => {
    const saved = submissionId && db.prepare('SELECT reading_id FROM water_submissions WHERE submission_id=?').get(submissionId);
    if (saved) return 200;
    const original = replaces ? db.prepare('SELECT recorded_at FROM manual_water_readings WHERE id=? AND id NOT IN (SELECT replaces FROM water_submissions WHERE replaces IS NOT NULL)').get(replaces) : undefined;
    if (replaces && !original) return 409;
    const row = db.prepare('INSERT INTO manual_water_readings (recorded_at, hot_water, cold_water) VALUES (?, ?, ?)').run(recordedAt ?? original?.recorded_at ?? now, hotWater ?? null, coldWater ?? null);
    db.prepare('INSERT INTO water_submissions VALUES (?,?,?,?)').run(row.lastInsertRowid,submissionId??null,now,replaces??null);
    return 201;
  });
  return reply.code(result).send(result===409?{error:'This reading was already replaced.'}:{ok:true});
});
const electricitySchema = z.object({ kwh: z.number().nonnegative() });
app.post('/api/electricity-readings', privateRoute, async (request, reply) => {
  const reading = electricitySchema.safeParse(request.body);
  if (!reading.success) return reply.code(400).send({ error: 'Enter a valid, non-negative electricity meter reading.' });
  db.prepare('INSERT INTO electricity_readings (recorded_at, kwh) VALUES (?, ?)').run(Date.now(), reading.data.kwh);
  return reply.code(201).send({ ok: true });
});

app.get('/api/export', privateRoute, async (_request, reply) => {
  const snapshots = db.prepare('SELECT source,first_seen AS firstSeen,last_seen AS lastSeen,content FROM snapshots ORDER BY id').all().map((row) => ({ source: row.source, firstSeen: row.firstSeen, lastSeen: row.lastSeen, chart: gunzipSync(row.content as Uint8Array).toString('utf8') }));
  return reply.header('Content-Disposition', 'attachment; filename="heat-water-archive.json"').send({ readings: allReadings(db), manualWaterReadings: manualWaterReadings(db,-1,true), waterSubmissions: db.prepare('SELECT * FROM water_submissions').all(), electricityReadings: electricityReadings(db), eonReadings: eonReadings(db), snapshots });
});
app.post('/api/push', privateRoute, async (request, reply) => {
  const parsed = subscriptionSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: 'This browser’s notification subscription is unsupported.' });
  const exists = db.prepare('SELECT 1 FROM subscriptions WHERE endpoint=?').get(parsed.data.endpoint);
  if (!exists && Number(db.prepare('SELECT count(*) AS n FROM subscriptions').get()?.n ?? 0) >= 16) return reply.code(409).send({ error: 'The notification device limit has been reached.' });
  db.prepare('INSERT INTO subscriptions VALUES(?,?) ON CONFLICT(endpoint) DO UPDATE SET subscription=excluded.subscription').run(parsed.data.endpoint, JSON.stringify(parsed.data));
  return { ok: true };
});
app.delete('/api/push', privateRoute, async (request, reply) => {
  const parsed = z.object({ endpoint: z.string().max(2048) }).safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: 'Invalid notification subscription.' });
  db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(parsed.data.endpoint);
  return { ok: true };
});

app.post('/api/push/test', { ...privateRoute, config: { rateLimit: { max: 3, timeWindow: '1 minute' } } }, async (request, reply) => {
  const parsed = z.object({ endpoint: z.string().max(2048) }).safeParse(request.body);
  if (!parsed.success || !db.prepare('SELECT 1 FROM subscriptions WHERE endpoint=?').get(parsed.data.endpoint)) return reply.code(400).send({ error: 'Enable notifications on this device first.' });
  const id = `test:${randomUUID()}`;
  const now = Date.now();
  transaction(db, () => {
    db.prepare("INSERT INTO notices VALUES(?,?,'sync','Test notification','Web Push is configured for this device.')").run(id, now);
    db.prepare('INSERT INTO deliveries (notice,endpoint,next_attempt) VALUES(?,?,?)').run(id, parsed.data.endpoint, now);
  });
  return { ok: true };
});

const dist = resolve('dist');
if (!existsSync(dist)) throw new Error('Build the frontend before starting the server.');
await app.register(staticFiles, { root: dist, cacheControl: false, index: false, wildcard: false });
app.get('/', async (_request, reply) => reply.sendFile('index.html'));
app.addHook('onSend', async (request, reply, payload) => {
  if (request.url.startsWith('/assets/') && reply.statusCode === 200) reply.header('Cache-Control', 'public, max-age=31536000, immutable');
  return payload;
});
app.setNotFoundHandler(async (_request, reply) => reply.code(404).send({ error: 'Page not found.' }));
const stop = startWorker(db, origin.startsWith('https://') ? origin : 'mailto:admin@example.invalid');
await app.listen({ host: '127.0.0.1', port });
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, async () => {
  if (closing) return;
  closing = true;
  await app.close();
  await Promise.all([stop(), eon.stop()]);
  db.close();
});
