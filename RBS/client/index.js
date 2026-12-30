// The only way interfaces reach RBS: an HTTP call to the server.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ENV_FILE, RbsError } from '../shared/config.js';
import { bookToken as tokenForBooking } from '../shared/book-token.js';
import { readEnvFile } from '../shared/env.js';

const CLIENT_FILE = join(homedir(), '.config', 'sit-rbs', 'client.env');
const LOCAL = new Set(['127.0.0.1', 'localhost', '[::1]']);

export async function clientSettings(env = process.env, files = [CLIENT_FILE, ENV_FILE]) {
  let settings = { url: env.RBS_URL, token: env.RBS_TOKEN };
  for (const file of files) {
    if (settings.url && settings.token) break;
    const values = await readEnvFile(file);
    settings = { url: settings.url || values.RBS_URL, token: settings.token || values.RBS_TOKEN };
  }
  return { url: settings.url || 'http://127.0.0.1:8787', token: settings.token,
    allowHttp: env.RBS_ALLOW_HTTP === '1' };
}

// Failures that mean a booking or cancellation was never sent to RBS. Anything else may have happened.
export const NOTHING_SENT = new Set(['BOOKING_NOT_ALLOWED', 'BUSY', 'LOGIN_BLOCKED', 'NOT_CONFIGURED',
  'ROOM_NOT_FOUND', 'ROOM_NOT_BOOKABLE']);
export const wasNotSent = error => NOTHING_SENT.has(error.code) || Boolean(error.code?.startsWith('INVALID'));

export function createClient({ url, token, bookToken, allowHttp = false }) {
  const base = new URL(url);
  if (base.protocol !== 'https:' && !LOCAL.has(base.hostname) && !allowHttp) {
    throw new RbsError('INSECURE_URL', 'Use https, an SSH tunnel to 127.0.0.1, or set RBS_ALLOW_HTTP=1 on a private network.');
  }
  if (!token) throw new RbsError('NOT_CONFIGURED', 'Set RBS_TOKEN to the server token.');
  return async function call(route, body = {}, { signal } = {}) {
    let response;
    let result;
    try {
      const limit = AbortSignal.timeout(route === 'plan' ? 290_000 : 200_000);
      response = await fetch(new URL(`/v1/${route}`, base), {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
          ...((route === 'book' || route === 'cancel') && bookToken && { 'x-rbs-book-token': bookToken }) },
        body: JSON.stringify(body),
      });
      result = await response.json();
    } catch (error) {
      if (error.name === 'TimeoutError') {
        throw new RbsError('TIMEOUT', 'The server is still working or stuck. Wait before retrying.');
      }
      throw new RbsError('SERVER_UNREACHABLE', 'Could not reach the RBS server. Check that it is running.');
    }
    if (!response.ok) throw new RbsError(result.error ?? 'FAILED', result.message ?? 'The request failed.');
    return result;
  };
}

// Only an interface acting on a person's request (the bot's buttons, or the MCP tools for an agent) asks for `booking`.
export const connect = async ({ booking = false } = {}) => createClient({ ...await clientSettings(),
  ...(booking && { bookToken: await tokenForBooking() }) });
