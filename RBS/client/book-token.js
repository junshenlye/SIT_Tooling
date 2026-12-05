// Booking needs a second secret, so that a client holding only RBS_TOKEN (such as the agent) cannot book.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR } from '../core/config.js';

export async function bookToken({ create = false, directory = DATA_DIR } = {}) {
  if (process.env.RBS_BOOK_TOKEN) return process.env.RBS_BOOK_TOKEN;
  const file = join(directory, 'book-token');
  if (create) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  return (await readFile(file, 'utf8').catch(() => '')).trim() || undefined;
}
