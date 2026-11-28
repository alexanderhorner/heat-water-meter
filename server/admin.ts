import { randomBytes } from 'node:crypto';
import { backup } from 'node:sqlite';
import { chmod, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, openDatabase, setSetting, transaction } from './db.ts';
import { dataDir, databasePath } from './settings.ts';

process.umask(0o077);
const db = openDatabase(databasePath);
try {
  switch (process.argv[2]) {
    case 'setup-code': {
      if (db.prepare('SELECT 1 FROM credentials LIMIT 1').get()) throw new Error('The owner is already enrolled.');
      const code = randomBytes(24).toString('base64url');
      transaction(db, () => {
        db.prepare("DELETE FROM challenges WHERE purpose='setup'").run();
        setSetting(db, 'setup_hash', digest(code));
        setSetting(db, 'setup_expires', String(Date.now() + 48 * 3_600_000));
      });
      console.log(code);
      break;
    }
    case 'resume': {
      db.prepare("DELETE FROM settings WHERE key IN ('sync_paused','next_sync','sync_failures','sync_issue','provider_session')").run();
      break;
    }
    case 'backup': {
      const name = `backup-${new Date().toISOString().slice(0, 10)}.sqlite`;
      const temporary = join(dataDir, '.backup.sqlite');
      await rm(temporary, { force: true });
      await backup(db, temporary);
      await chmod(temporary, 0o600);
      await rename(temporary, join(dataDir, name));
      const files = (await readdir(dataDir)).filter((file) => /^backup-\d{4}-\d{2}-\d{2}\.sqlite$/.test(file)).sort().reverse();
      for (const file of files.slice(7)) await rm(join(dataDir, file));
      break;
    }
    default: throw new Error('Usage: admin.ts setup-code|resume|backup');
  }
} finally { db.close(); }
