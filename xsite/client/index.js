// How the MCP and Telegram layers reach the server. They hold no SIT password and no cookies.
import { readFile } from 'node:fs/promises';
import { XsiteError } from '../core/config.js';

export function createClient({ url, token, ownerToken }) {
  if (!url || !token) throw new XsiteError('NOT_CONFIGURED', 'Set XSITE_URL and XSITE_TOKEN.');
  const call = route => async (body = {}) => {
    let reply;
    try {
      const response = await fetch(new URL(`/v1/${route}`, url), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(290_000),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
          ...(ownerToken && { 'x-xsite-owner-token': ownerToken }) },
        body: JSON.stringify(body),
      });
      reply = await response.json();
    } catch {
      throw new XsiteError('SERVER_UNREACHABLE', 'The xSiTe server is not answering.');
    }
    if (reply.error) throw new XsiteError(reply.error, reply.message);
    return reply.result;
  };
  // client.overview(), client.read({ module, file }) and so on, matching the service.
  return new Proxy({}, { get: (_, route) => route === 'then' ? undefined : call(route) });
}

// `owner` also loads the second token, which signing in needs.
export async function connect({ owner = false, env = process.env } = {}) {
  const ownerToken = owner && env.XSITE_OWNER_TOKEN_FILE ?
    (await readFile(env.XSITE_OWNER_TOKEN_FILE, 'utf8')).trim() : undefined;
  return createClient({ url: env.XSITE_URL, token: env.XSITE_TOKEN, ownerToken });
}
