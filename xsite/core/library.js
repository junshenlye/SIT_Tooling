// Reads the last snapshot from disk. Nothing here contacts xSiTe.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SNAPSHOT_DIR, XsiteError } from './config.js';
import { loadForums, thread } from './forums.js';

const missing = () => new XsiteError('NO_SNAPSHOT', 'There is no snapshot yet. Take one first.');
const plain = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

async function folders(root) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => { throw missing(); });
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

// The one module folder whose name contains every word of `match`.
export async function findModule(match, root = SNAPSHOT_DIR) {
  const all = await folders(root);
  const words = plain(match).split(' ');
  const found = all.filter(name => words.every(word => plain(name).includes(word)));
  if (found.length === 1) return join(root, found[0]);
  throw new XsiteError(found.length ? 'SEVERAL_MODULES' : 'NO_SUCH_MODULE',
    `${found.length ? 'Several modules match' : 'No module matches'}. Use one of: ${(found.length ? found : all).join(', ')}`);
}

export const readOverview = (root = SNAPSHOT_DIR) =>
  readFile(join(root, 'overview.md'), 'utf8').catch(() => { throw missing(); });

export async function readModule(match, root = SNAPSHOT_DIR) {
  const folder = await findModule(match, root);
  const summary = await readFile(join(folder, 'summary.md'), 'utf8').catch(() => { throw missing(); });
  const files = await readdir(join(folder, 'files')).catch(() => []);
  return { summary, files: files.filter(name => !name.startsWith('.')).sort().map(name => join(folder, 'files', name)) };
}

export const readThread = async (match, id, root = SNAPSHOT_DIR) =>
  thread(await loadForums(await findModule(match, root)), id);
