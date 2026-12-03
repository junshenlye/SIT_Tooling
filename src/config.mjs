import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const envFile = resolve(project, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const portal = new URL('https://rbs.singaporetech.edu.sg/');
export const bookingPath = '/SRB001/SRB001Page';
export const dashboardPath = '/DHB001/DHB001Page';
export const profile = resolve(project, process.env.SIT_PROFILE_DIR ||
  resolve(homedir(), '.local', 'share', 'sit-tooling', 'chrome-profile'));
const mapPath = resolve(project, process.env.RBS_MAP_FILE || 'rbs.local.json');

export class TaskError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function readMap() {
  if (!existsSync(mapPath)) return {};
  try {
    const map = JSON.parse(readFileSync(mapPath, 'utf8'));
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('Expected an object');
    return map;
  } catch {
    throw new TaskError('INVALID_CONFIGURATION', 'Check the local RBS map JSON.');
  }
}

export function portalUrl(path) {
  const url = new URL(path, portal);
  if (url.origin !== portal.origin || url.username || url.password) {
    throw new TaskError('INVALID_CONFIGURATION', 'RBS routes must use the official RBS origin.');
  }
  return url.href;
}
