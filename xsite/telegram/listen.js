// Takes updates from the router in deploy/ instead of polling Telegram, so one bot token can serve several bots.
// An update is trusted as coming from the owner's chat, so only a caller holding the router's secret may send one.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const digest = value => createHash('sha256').update(String(value)).digest();

export function listen(handle, { secret, port = 8790, report = error => console.error(error.message) }) {
  const expected = digest(secret);
  const server = createServer((request, response) => {
    if (!timingSafeEqual(digest(request.headers['x-router-secret'] ?? ''), expected) ||
      request.method !== 'POST' || request.url !== '/update') return response.writeHead(404).end();
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => {
      body += chunk;
      if (body.length > 1_000_000) request.destroy();
    });
    request.on('end', () => {
      let update;
      try {
        update = JSON.parse(body);
      } catch {
        return response.writeHead(400).end();
      }
      // Answered before the work is done: a booking or a refresh can take minutes.
      response.writeHead(204).end();
      Promise.resolve().then(() => handle(update)).catch(report);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => resolve(server));
  });
}
