#!/usr/bin/env node
// Long polling: the bot calls Telegram, so no port is opened to the internet.
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from '../client/index.js';
import { XsiteError } from '../core/config.js';
import { COMMANDS, createBot, untilHour } from './bot.js';
import { listen } from './listen.js';
import { fileFrom } from './upload.js';

try {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const userId = Number(process.env.TELEGRAM_USER_ID);
  if (!token || !Number.isSafeInteger(userId) || userId <= 0) {
    throw new XsiteError('NOT_CONFIGURED', 'Set TELEGRAM_BOT_TOKEN and your numeric TELEGRAM_USER_ID.');
  }
  const xsite = await connect({ owner: true });

  // A file has to be uploaded as a form; everything else is JSON.
  function encode({ document, ...body }) {
    if (!document) return { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) form.set(key, String(value));
    form.set('document', new Blob([document.bytes]), document.name);
    return { body: form };
  }

  // Errors name the method only: the request URL contains the bot token.
  async function telegram(method, body) {
    let reply;
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`,
        { method: 'POST', signal: AbortSignal.timeout(120_000), ...encode(body) });
      reply = await response.json();
    } catch {
      throw new Error(`Telegram ${method} failed to connect`);
    }
    if (!reply.ok) throw new Error(`Telegram ${method}: ${reply.description}`);
    return reply.result;
  }

  const report = error => console.error(error.message);
  const bot = createBot({ telegram, xsite, userId, report, download: fileFrom({ telegram, token }) });

  const hour = Number(process.env.XSITE_DIGEST_HOUR ?? 8);
  if (hour >= 0 && hour < 24) {
    (async () => {
      if ((Date.now() / 3_600_000 + 8) % 24 >= hour - 1 / 60) await bot.missed(userId).catch(report);
      for (;;) {
        // Counted from a minute ahead, so a timer that fires early cannot send it twice.
        await delay(untilHour(hour, Date.now() + 60_000) + 60_000);
        await bot.daily(userId).catch(report);
      }
    })();
  }

  // Messages from the server's automatic sign-in. With that feature off there are never any.
  (async () => {
    for (;;) {
      await delay(20_000);
      // An unreachable server is reported by whatever the owner does next, not every 20 seconds.
      await bot.notices(userId).catch(error => { if (!(error instanceof XsiteError)) report(error); });
    }
  })();

  if (process.env.ROUTER_SECRET) {
    // Sharing one bot with another system: the router polls Telegram and owns the command menu.
    await listen(update => bot.handle(update), { secret: process.env.ROUTER_SECRET, port: Number(process.env.XSITE_BOT_PORT || 8790), report });
    console.error('Telegram bot running behind the router.');
  } else await poll();

  async function poll() {
  // Taps made while the bot was off are dropped, not replayed later.
  await telegram('deleteWebhook', { drop_pending_updates: true });
  await telegram('setMyCommands', { commands: COMMANDS });
  const { username } = await telegram('getMe', {});
  console.error(`Telegram bot running. Message @${username} in a private chat.`);
  let offset = 0;
  for (;;) {
    try {
      const updates = await telegram('getUpdates',
        { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] });
      for (const update of updates) {
        offset = update.update_id + 1;
        bot.handle(update).catch(report); // Not awaited, so a long job does not freeze the bot.
      }
    } catch (error) {
      report(error);
      await delay(5000);
    }
  }
  }
} catch (error) {
  console.error(`${error.code ?? 'ERROR'}: ${error.message}`);
  process.exitCode = 1;
}
