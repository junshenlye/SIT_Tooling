import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ORIGIN = 'https://xsite.singaporetech.edu.sg';
export const HOME_PATH = '/d2l/home';
export const SSO_PATH = '/d2l/lp/auth/saml/login'; // The "SIT Login" button.
export const LOGIN_HOST = 'fs.singaporetech.edu.sg'; // The only place the password may be typed.
export const CODE_HOSTS = [LOGIN_HOST, 'login.microsoftonline.com']; // Where a code may be typed.

export const ENV_FILE = process.env.XSITE_ENV_FILE || fileURLToPath(new URL('../.env', import.meta.url));
export const DATA_DIR = process.env.XSITE_DATA_DIR || join(homedir(), '.local', 'share', 'sit-xsite');
export const SESSION_FILE = join(DATA_DIR, 'session.json');
export const BLOCK_FILE = join(DATA_DIR, 'login-blocked.json');
export const AUTO_FILE = join(DATA_DIR, 'auto-signin.json');
export const DRAFTS_FILE = join(DATA_DIR, 'drafts.json');
// "bundled" uses Playwright's own Chromium (the server image) and has no visible window.
export const BUNDLED_BROWSER = process.env.XSITE_BROWSER === 'bundled';
// Your marks and announcements. Kept in the system folder so you and a model can open them; git ignores it.
export const SNAPSHOT_DIR = process.env.XSITE_SNAPSHOT_DIR || fileURLToPath(new URL('../snapshot', import.meta.url));

export class XsiteError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
