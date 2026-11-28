import { get } from 'node:http';

const origin = new URL(process.env.METER_ORIGIN ?? 'http://localhost:8082');
const edge = process.argv.includes('--edge');
const port = process.env.PORT ?? '8082';
try {
  if (edge) {
    const response = await fetch(new URL('/api/health', origin), { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok || (await response.json()).ok !== true) throw new Error('edge health check failed');
  } else await new Promise<void>((resolve, reject) => {
    const request = get({ host: '127.0.0.1', port, path: '/api/health', headers: { Host: origin.host }, timeout: 3500 }, (response) => {
      response.resume();
      if (response.statusCode === 200) resolve();
      else reject(new Error('not ready'));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', reject);
  });
} catch {
  console.error(edge ? 'Heat & Water public HTTPS check failed.' : 'Heat & Water readiness, worker heartbeat, or free-space check failed.');
  process.exitCode = 1;
}
