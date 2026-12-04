import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ORIGIN = 'https://rbs.singaporetech.edu.sg';
export const LOGIN_HOST = 'fs.singaporetech.edu.sg'; // The only place the password may be typed.
export const BOOKING_PATH = '/SRB001/SRB001Page';
export const DASHBOARD_PATH = '/DHB001/DHB001Page';

export const ENV_FILE = process.env.RBS_ENV_FILE || fileURLToPath(new URL('../../.env', import.meta.url));
export const DATA_DIR = process.env.RBS_DATA_DIR || join(homedir(), '.local', 'share', 'sit-rbs');
export const SESSION_FILE = join(DATA_DIR, 'session.json');
export const BLOCK_FILE = join(DATA_DIR, 'login-blocked.json');

// "bundled" uses Playwright's own Chromium (the server image) and has no visible window.
export const BUNDLED_BROWSER = process.env.RBS_BROWSER === 'bundled';

export class RbsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
