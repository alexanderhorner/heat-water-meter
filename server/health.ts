import { get } from 'node:http';

const host = new URL(process.env.METER_ORIGIN ?? 'http://localhost:8082').host;
const port = process.env.PORT ?? '8082';
try {
  const status = await new Promise<number>((resolve, reject) => {
    const request = get({ host: '127.0.0.1', port, path: '/api/health', headers: { Host: host }, timeout: 3500 }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on('timeout', () => request.destroy());
    request.on('error', reject);
  });
  if (status !== 200) throw new Error('not ready');
} catch {
  console.error('Heat & Water readiness, worker heartbeat, or free-space check failed.');
  process.exitCode = 1;
}
