import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const dataDir = process.env.STATE_DIRECTORY || process.env.METER_DATA_DIR || './state';
export const databasePath = join(dataDir, 'meter.sqlite');

const credentials = z.object({ username: z.string().min(1), password: z.string().min(1) });
export function providerCredentials() {
  const path = process.env.CREDENTIALS_DIRECTORY;
  const file = path ? join(path, 'brunata.json') : process.env.METER_BRUNATA_FILE;
  if (!file) return null;
  try { return credentials.parse(JSON.parse(readFileSync(file, 'utf8'))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('The BRUNATA credential file is invalid.');
  }
}
