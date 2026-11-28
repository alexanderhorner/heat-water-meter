import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, RegistrationResponseJSON, WebAuthnCredential } from '@simplewebauthn/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { digest, getSetting, transaction } from './db.ts';
import type { DB } from './db.ts';

const makeToken = () => randomBytes(32).toString('base64url');
const challengeAge = 5 * 60;
const sessionAge = 14 * 24 * 60 * 60;
const required = { config: { rateLimit: { max: 25, timeWindow: '1 minute' } } };
const credentialList = (db: DB) => db.prepare('SELECT id, transports FROM credentials').all().map((row) => ({ id: String(row.id), transports: JSON.parse(String(row.transports)) as NonNullable<WebAuthnCredential['transports']> }));

export function authRoutes(app: FastifyInstance, db: DB, origin: string) {
  const rpID = new URL(origin).hostname;
  const secure = origin.startsWith('https:');
  const sessionName = secure ? '__Host-meter-session' : 'meter-session';
  const challengeName = secure ? '__Host-meter-challenge' : 'meter-challenge';
  const cookie = { path: '/', secure, httpOnly: true, sameSite: 'strict' as const };
  const isOwner = (request: FastifyRequest) => {
    const token = request.cookies[sessionName];
    return Boolean(token && db.prepare('SELECT 1 FROM sessions WHERE id=? AND expires>?').get(digest(token), Date.now()));
  };
  const ownerOnly = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!isOwner(request)) return reply.code(401).send({ error: 'Unlock with your passkey.' });
  };
  const login = (reply: FastifyReply) => {
    const token = makeToken();
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES(?,?)').run(digest(token), Date.now() + sessionAge * 1000);
    reply.setCookie(sessionName, token, { ...cookie, maxAge: sessionAge });
  };
  const issue = (reply: FastifyReply, purpose: string, challenge: string) => {
    const token = makeToken();
    const now = Date.now();
    db.prepare('DELETE FROM challenges WHERE expires<=?').run(now);
    db.prepare('INSERT INTO challenges VALUES(?,?,?,?)').run(digest(token), challenge, purpose, now + challengeAge * 1000);
    reply.setCookie(challengeName, token, { ...cookie, maxAge: challengeAge });
  };
  const consume = (request: FastifyRequest, reply: FastifyReply) => {
    reply.clearCookie(challengeName, cookie);
    const key = request.cookies[challengeName];
    if (!key) return undefined;
    return db.prepare('DELETE FROM challenges WHERE id=? AND expires>? RETURNING challenge,purpose').get(digest(key), Date.now()) as { challenge: string; purpose: string } | undefined;
  };

  app.get('/api/session', async (request) => ({ signedIn: isOwner(request), needsSetup: credentialList(db).length === 0 }));
  app.post('/api/passkeys/register/options', required, async (request, reply) => {
    const keys = credentialList(db);
    const setup = keys.length === 0;
    if (setup) {
      const code = z.object({ code: z.string().max(128) }).safeParse(request.body);
      const hash = getSetting(db, 'setup_hash');
      const expires = Number(getSetting(db, 'setup_expires') ?? 0);
      if (!hash || expires <= Date.now() || !code.success || !timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(digest(code.data.code.trim()), 'hex'))) {
        return reply.code(401).send({ error: 'Enter the setup code from the server.' });
      }
    } else if (!isOwner(request)) return reply.code(401).send({ error: 'Unlock with your passkey.' });
    const options = await generateRegistrationOptions({ rpID, rpName: 'Heat & Water', userName: 'Owner', userID: new TextEncoder().encode('heat-water-meter-owner-v1'), attestationType: 'none', excludeCredentials: keys, authenticatorSelection: { residentKey: 'required', userVerification: 'required' } });
    issue(reply, setup ? 'setup' : 'add', options.challenge);
    return options;
  });
  app.post('/api/passkeys/register/verify', required, async (request, reply) => {
    const challenge = consume(request, reply);
    const purpose = challenge?.purpose;
    if (!challenge || (purpose !== 'setup' && purpose !== 'add') || (purpose === 'add' && !isOwner(request))) {
      return reply.code(400).send({ error: 'Start passkey enrollment again.' });
    }
    let result;
    try { result = await verifyRegistrationResponse({ response: request.body as RegistrationResponseJSON, expectedChallenge: challenge.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }); } catch { /* invalid authenticator response */ }
    if (!result?.verified || !result.registrationInfo) return reply.code(400).send({ error: 'Passkey enrollment could not be verified.' });
    const { credential } = result.registrationInfo;
    const added = transaction(db, () => {
      if (purpose === 'setup' && credentialList(db).length) return false;
      const created = db.prepare('INSERT OR IGNORE INTO credentials VALUES(?,?,?,?)').run(credential.id, credential.publicKey, credential.counter, JSON.stringify(credential.transports ?? [])).changes;
      if (purpose === 'setup' && created) db.prepare("DELETE FROM settings WHERE key IN ('setup_hash','setup_expires')").run();
      return Boolean(created);
    });
    if (!added) return reply.code(409).send({ error: 'This passkey is already enrolled or setup changed.' });
    if (purpose === 'setup') login(reply);
    return { ok: true };
  });
  app.post('/api/passkeys/authenticate/options', required, async (_request, reply) => {
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    issue(reply, 'login', options.challenge);
    return options;
  });
  app.post('/api/passkeys/authenticate/verify', required, async (request, reply) => {
    const challenge = consume(request, reply);
    const response = request.body as AuthenticationResponseJSON | null;
    if (challenge?.purpose !== 'login' || typeof response?.id !== 'string') return reply.code(400).send({ error: 'Start passkey sign-in again.' });
    const row = db.prepare('SELECT * FROM credentials WHERE id=?').get(response.id) as { id: string; public_key: Uint8Array; counter: number; transports: string } | undefined;
    if (!row) return reply.code(401).send({ error: 'This passkey is unknown.' });
    let result;
    try { result = await verifyAuthenticationResponse({ response, expectedChallenge: challenge.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true, credential: { id: row.id, publicKey: new Uint8Array(row.public_key), counter: row.counter, transports: JSON.parse(row.transports) } }); } catch { /* invalid authenticator response */ }
    if (!result?.verified) return reply.code(401).send({ error: 'Passkey sign-in could not be verified.' });
    const changed = db.prepare('UPDATE credentials SET counter=? WHERE id=? AND counter=?').run(result.authenticationInfo.newCounter, row.id, row.counter);
    if (!changed.changes) return reply.code(409).send({ error: 'Start passkey sign-in again.' });
    login(reply);
    return { ok: true };
  });
  app.post('/api/sign-out', { preHandler: ownerOnly }, async (request, reply) => {
    db.prepare('DELETE FROM sessions WHERE id=?').run(digest(request.cookies[sessionName]!));
    reply.clearCookie(sessionName, cookie);
    return { ok: true };
  });
  return ownerOnly;
}
