// The only program that polls Telegram. It passes each update to the bot it belongs to.
import { setTimeout as delay } from 'node:timers/promises';
import { COMMANDS, createRouter } from './router.js';

const { TELEGRAM_BOT_TOKEN: token, ROUTER_SECRET: secret, RBS_BOT_URL, XSITE_BOT_URL } = process.env;
const userId = Number(process.env.TELEGRAM_USER_ID);
if (!token || !secret || !RBS_BOT_URL || !XSITE_BOT_URL || !Number.isSafeInteger(userId) || userId <= 0) {
  console.error('Set TELEGRAM_BOT_TOKEN, TELEGRAM_USER_ID, ROUTER_SECRET, RBS_BOT_URL and XSITE_BOT_URL.');
  process.exit(1);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));

// Errors name the method only: the request URL contains the bot token.
async function telegram(method, body) {
  let reply;
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST',
      signal: AbortSignal.timeout(70_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    reply = await response.json();
  } catch {
    throw new Error(`Telegram ${method} failed to connect`);
  }
  if (!reply.ok) throw new Error(`Telegram ${method}: ${reply.description}`);
  return reply.result;
}

const urls = { rbs: RBS_BOT_URL, xsite: XSITE_BOT_URL };
async function forward(to, update) {
  const response = await fetch(`${urls[to]}/update`, { method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: { 'content-type': 'application/json', 'x-router-secret': secret }, body: JSON.stringify(update) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

const report = error => console.error(error.message);
const handle = createRouter({ telegram, forward, userId, report });
// Taps made while the router was off are dropped, not replayed later.
await telegram('deleteWebhook', { drop_pending_updates: true });
await telegram('setMyCommands', { commands: COMMANDS });
const { username } = await telegram('getMe', {});
console.error(`Router running. Message @${username} in a private chat.`);
let offset = 0;
for (;;) {
  try {
    const updates = await telegram('getUpdates',
      { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] });
    for (const update of updates) {
      offset = update.update_id + 1;
      handle(update).catch(report);
    }
  } catch (error) {
    report(error);
    await delay(5000);
  }
}
