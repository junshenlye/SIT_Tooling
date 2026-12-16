#!/usr/bin/env node
// Long polling: the bot calls Telegram, so no port is opened to the internet.
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { connect } from '../client/index.js';
import { RbsError } from '../shared/config.js';
import { readEnvFile } from '../shared/env.js';
import { createBot } from './bot.js';
import { listen } from './listen.js';

try {
  const file = await readEnvFile(process.env.TELEGRAM_ENV_FILE ||
    fileURLToPath(new URL('../telegram.env', import.meta.url)));
  const settings = { ...file, ...process.env };
  const token = settings.TELEGRAM_BOT_TOKEN;
  const userId = Number(settings.TELEGRAM_USER_ID);
  if (!token || !Number.isSafeInteger(userId) || userId <= 0) {
    throw new RbsError('NOT_CONFIGURED', 'Set TELEGRAM_BOT_TOKEN and your numeric TELEGRAM_USER_ID.');
  }
  process.env.RBS_URL ||= settings.RBS_URL ?? '';
  process.env.RBS_TOKEN ||= settings.RBS_TOKEN ?? '';
  const rbs = await connect({ booking: true });

  // A picture has to be uploaded as a form; everything else is JSON.
  function encode({ photo, ...body }) {
    if (!photo) return { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) form.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    form.set('photo', new Blob([photo], { type: 'image/png' }), 'rooms.png');
    return { body: form };
  }

  // Errors name the method only: the request URL contains the bot token.
  async function telegram(method, body) {
    let reply;
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', signal: AbortSignal.timeout(70_000), ...encode(body),
      });
      reply = await response.json();
    } catch {
      throw new Error(`Telegram ${method} failed to connect`);
    }
    if (!reply.ok) throw new Error(`Telegram ${method}: ${reply.description}`);
    return reply.result;
  }

  const handle = createBot({ telegram, rbs, userId, report: error => console.error(error.message) });
  if (settings.ROUTER_SECRET) {
    // Sharing one bot with another system: the router polls Telegram and owns the command menu.
    await listen(handle, { secret: settings.ROUTER_SECRET, port: Number(settings.RBS_BOT_PORT || 8790) });
    console.error('Telegram bot running behind the router.');
  } else await poll();

  async function poll() {
  // Taps made while the bot was off are dropped, not replayed later.
  await telegram('deleteWebhook', { drop_pending_updates: true });
  // Replaces the whole command list, so retired commands disappear from the menu.
  await telegram('setMyCommands', { commands: [
    { command: 'book', description: 'Book a room, court or table' },
    { command: 'room', description: 'Free discussion rooms' },
    { command: 'badminton', description: 'Free badminton courts' },
    { command: 'pool', description: 'Free pool tables' },
    { command: 'tennis', description: 'Free tennis courts' },
    { command: 'sports', description: 'All sports and recreation' },
    { command: 'booking', description: 'My upcoming bookings' },
  ] });
  const { username } = await telegram('getMe', {});
  console.error(`Telegram bot running. Message @${username} in a private chat.`);
  let offset = 0;
  for (;;) {
    try {
      const updates = await telegram('getUpdates',
        { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] });
      for (const update of updates) {
        offset = update.update_id + 1;
        // Not awaited, so a slow search does not freeze the menus. The server serialises RBS.
        handle(update).catch(error => console.error(error.message));
      }
    } catch (error) {
      console.error(error.message);
      await delay(5000);
    }
  }
  }
} catch (error) {
  console.error(`${error.code ?? 'ERROR'}: ${error.message}`);
  process.exitCode = 1;
}
