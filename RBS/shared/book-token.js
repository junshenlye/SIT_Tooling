// Booking needs a second secret: RBS_TOKEN alone (all the command line sends) cannot book or cancel. The bot and
// the MCP server on this computer send it; the remote MCP server only when RBS_MCP_BOOKING is 1.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR } from './config.js';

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
