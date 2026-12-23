import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { MAX_ADDED } from '../core/added.js';
import { XsiteError } from '../core/config.js';

const ROUTES = new Set(['overview', 'tasks', 'activity', 'module', 'files', 'read', 'search', 'hints', 'health', 'find', 'favourite', 'thread', 'file',
  'shelf', 'catalog', 'pin', 'status', 'refresh', 'download', 'forums', 'login', 'code', 'notice']);
export const OWNER_ROUTES = new Set(['login', 'code', 'notice']); // These need the second token.
for (const route of ['addfile', 'dropfile']) { ROUTES.add(route); OWNER_ROUTES.add(route); }
const LARGE = { addfile: Math.ceil(MAX_ADDED * 4 / 3) + 32_768 }; // A file, as base64.
const digest = value => createHash('sha256').update(value).digest();
const same = (given, expected) => timingSafeEqual(digest(given), digest(expected));

async function readBody(request, limit = 32_768) {
  // Refused before reading where possible, so that the caller gets the answer.
  if (Number(request.headers['content-length']) > limit) throw new XsiteError('INVALID_REQUEST', 'The request is too large.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    if ((size += chunk.length) > limit) throw new XsiteError('INVALID_REQUEST', 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* reported below */ }
  throw new XsiteError('INVALID_REQUEST', 'Send a JSON object.');
}

export function createHttpServer({ service, token, ownerToken }) {
  if (!token || token.length < 32) throw new XsiteError('NOT_CONFIGURED', 'XSITE_TOKEN must be at least 32 characters.');

  return createServer(async (request, response) => {
    const reply = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    try {
      if (!same(request.headers.authorization ?? '', `Bearer ${token}`)) {
        return reply(401, { error: 'UNAUTHORIZED', message: 'Wrong or missing token.' });
      }
      const route = request.url.match(/^\/v1\/([a-z]+)$/)?.[1];
      if (request.method !== 'POST' || !ROUTES.has(route)) {
        return reply(404, { error: 'NOT_FOUND', message: 'Unknown request.' });
      }
      if (OWNER_ROUTES.has(route) && !(ownerToken && same(request.headers['x-xsite-owner-token'] ?? '', ownerToken))) {
        return reply(403, { error: 'OWNER_ONLY', message: 'Only your Telegram bot may do that.' });
      }
      reply(200, { result: await service[route](await readBody(request, LARGE[route])) });
    } catch (error) {
      if (error instanceof XsiteError) return reply(422, { error: error.code, message: error.message });
      console.error('Request failed:', error.name);
      reply(500, { error: 'FAILED', message: 'The xSiTe task failed.' });
    }
  });
}
