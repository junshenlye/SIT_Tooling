import { readFile, stat } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { RbsError } from './config.js';

// Read straight from the file so the password never enters the environment Chrome inherits.
export async function readEnvFile(file) {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new RbsError('BAD_ENV_FILE', `${file} could not be read.`);
  }
  if (process.platform !== 'win32' && info.mode & 0o077) {
    throw new RbsError('BAD_ENV_FILE', `Other users can read ${file}. Run: chmod 600 "${file}"`);
  }
  return parseEnv(await readFile(file, 'utf8'));
}
