import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { RbsError } from '../shared/config.js';

const ROUTES = new Set(['health', 'status', 'login', 'logout', 'find', 'earliest', 'overview', 'check', 'book', 'cancel', 'schedule', 'bookings', 'plan']);
const CHANGES = new Set(['book', 'cancel']); // These need the second token.
const STATUS = { LOGIN_BLOCKED: 423, LOGIN_REQUIRED: 409, BUSY: 429, ROOM_NOT_FOUND: 404 };
const digest = value => createHash('sha256').update(value).digest();

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    if ((size += chunk.length) > 16_384) throw new RbsError('INVALID_REQUEST', 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* reported below */ }
  throw new RbsError('INVALID_REQUEST', 'Send a JSON object.');
}

export function createHttpServer({ service, token, bookToken }) {
  if (!token || token.length < 32) throw new RbsError('NOT_CONFIGURED', 'RBS_TOKEN must be at least 32 characters.');
  const expected = digest(`Bearer ${token}`);

  return createServer(async (request, response) => {
    const reply = (code, body) => {
      response.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    try {
      if (!timingSafeEqual(digest(request.headers.authorization ?? ''), expected)) {
        return reply(401, { error: 'UNAUTHORIZED', message: 'Wrong or missing token.' });
      }
      const route = request.url.match(/^\/v1\/([a-z]+)$/)?.[1];
      if (request.method !== 'POST' || !ROUTES.has(route)) {
        return reply(404, { error: 'NOT_FOUND', message: 'Unknown request.' });
      }
      if (CHANGES.has(route) && !(bookToken &&
        timingSafeEqual(digest(request.headers['x-rbs-book-token'] ?? ''), digest(bookToken)))) {
        return reply(403, { error: 'BOOKING_NOT_ALLOWED', message: 'This client may not book or cancel.' });
      }
      reply(200, await service[route](await readBody(request)));
    } catch (error) {
      if (!(error instanceof RbsError)) {
        console.error('Request failed:', error.name);
        return reply(500, { error: 'FAILED', message: 'The RBS task failed.' });
      }
      reply(STATUS[error.code] ?? (error.code.startsWith('INVALID') ? 400 : 502),
        { error: error.code, message: error.message });
    }
  });
}
