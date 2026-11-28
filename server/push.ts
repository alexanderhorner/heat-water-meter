import { generateVAPIDKeys, sendNotification } from 'web-push';
import { z } from 'zod';
import { getSetting, setSetting } from './db.ts';
import type { DB } from './db.ts';

const supportedHost = /^(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)+push\.apple\.com|(?:[a-z0-9-]+\.)+notify\.windows\.com)$/;
const encodedKey = /^[A-Za-z0-9_-]+$/;
export const subscriptionSchema = z.object({
  endpoint: z.url().max(2048).refine((value) => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash && supportedHost.test(url.hostname);
  }),
  keys: z.object({ p256dh: z.string().length(87).regex(encodedKey), auth: z.string().length(22).regex(encodedKey) }),
});

export function pushKeys(db: DB) {
  const saved = getSetting(db, 'push_keys');
  if (saved) return JSON.parse(saved) as { publicKey: string; privateKey: string };
  const keys = generateVAPIDKeys();
  setSetting(db, 'push_keys', JSON.stringify(keys));
  return keys;
}

export async function sendPending(db: DB, subject: string, now: number) {
  const { publicKey, privateKey } = pushKeys(db);
  const pending = db.prepare(`SELECT d.notice,d.endpoint,d.attempts,s.subscription,n.kind FROM deliveries d JOIN subscriptions s USING(endpoint) JOIN notices n ON n.id=d.notice
    WHERE d.next_attempt<=? AND d.sent IS NULL AND d.attempts<6 ORDER BY d.next_attempt LIMIT 15`).all(now);
  for (const row of pending) {
    const endpoint = String(row.endpoint);
    const notice = String(row.notice);
    const attempts = Number(row.attempts) + 1;
    const titles = { weekly: 'Weekly usage report', monthly: 'Monthly usage report', anomaly: 'Unusual usage detected', sync: 'BRUNATA sync update' };
    const parsed = subscriptionSchema.safeParse(JSON.parse(String(row.subscription)));
    if (!parsed.success) {
      db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(endpoint);
      continue;
    }
    try {
      await sendNotification(parsed.data, JSON.stringify({ title: notice.startsWith('test:') ? 'Heat & Water test' : titles[row.kind as keyof typeof titles] ?? 'Heat & Water', id: notice }), { TTL: 86400, timeout: 10000, vapidDetails: { subject, publicKey, privateKey } });
      db.prepare('UPDATE deliveries SET sent=?,attempts=? WHERE notice=? AND endpoint=?').run(now, attempts, notice, endpoint);
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(endpoint);
      else db.prepare('UPDATE deliveries SET attempts=?,next_attempt=? WHERE notice=? AND endpoint=?').run(attempts, now + 60_000 * 5 ** attempts, notice, endpoint);
    }
  }
}
