// Buttons and commands, no AI. This is the only place a sign-in code is taken.
import { setTimeout as delay } from 'node:timers/promises';
import { ORDER } from '../core/catalog.js';
import { XsiteError } from '../core/config.js';
import { when } from '../core/text.js';
import { uploads } from './upload.js';

const button = (text, data) => ({ text, callback_data: data });
export const COMMANDS = [
  { command: 'todo', description: 'What is due, and what it needs' },
  { command: 'files', description: 'Your lecture notes, labs and briefs' },
  { command: 'xsite', description: 'Sign in or refresh xSiTe' },
  { command: 'clear', description: 'Empty this chat' },
];
const HELP = `${COMMANDS.map(({ command, description }) => `/${command}  ${description}`).join('\n')}\n\n` +
  'Or type what you want, like: week 5 lab\nOr send a lecture transcript (.vtt) with a caption, like: 1103 week 5 lecture';

const PAGE = 20;

const CODE_TIME = 3 * 60_000;
// The end of a name often tells two apart, so the middle is what goes.
const short = (text, most = 40) => text.length > most ?
  `${text.slice(0, Math.ceil(most * 0.55))}…${text.slice(-Math.floor(most * 0.45) + 1)}`.toWellFormed() : text;
const codeOf = module => /^[A-Z]{2,4}\d{4}[A-Z]?/.exec(module ?? '')?.[0];
// The two innermost folders on xSiTe, which say the most.
const place = folder => {
  const trail = (folder ?? '').split(' / ').filter(Boolean);
  return `${trail.length > 2 ? '… › ' : ''}${trail.slice(-2).map(name => short(name, 45)).join(' › ')}`;
};
// Files under their module and folder, numbered as their buttons are.
function listing(files, start = 0) {
  const groups = Map.groupBy(files, file => file.label ?? '');
  const sorted = [...groups.values()].flatMap(group => [...Map.groupBy(group, file => file.folder ?? '').values()].flat());
  const lines = sorted.flatMap((file, i) => {
    const before = sorted[i - 1];
    const newModule = file.label && file.label !== before?.label;
    const newFolder = file.folder && (newModule || file.folder !== before?.folder);
    return [...(newModule ? [`${i ? '\n' : ''}📘 ${file.label}`] : []), ...(newFolder ? [`📁 ${place(file.folder)}`] : []),
      `${start + i + 1}. ${short(file.title, 80)}`, ...(file.byName ? [`    (file name: ${short(file.file, 60)})`] : [])];
  });
  return { sorted, text: lines.join('\n') };
}
// A date that only a text gives, as a line in either message.
const quotedRow = ({ date, label, title, text, doubt }) => `${date}: ${short(title, 40)}: "${text}" (${short(label, 30)})${doubt ? ` ⚠ ${doubt}` : ''}`;
// What to do, numbered as the tick buttons are. One message holds only so much, so the rest is counted.
function todoList(found) {
  const shown = [];
  const age = found.days > 1 ? ` That is ${found.days} days ago: send /xsite.` : '';
  let text = `To do. xSiTe was last read ${found.taken ? when(found.taken) : 'never'}.${age}\nEmail and lectures are not included.`;
  if (found.gaps.length) text += `\nNot read last time: ${short(found.gaps.join(', '), 200)}.`;
  if (found.damaged) text += '\nWhat Claude saved cannot be read, so it is missing here. It has to be fixed on the server.';
  const texts = found.near.length ? `\n\nThis week, found in texts, not checked\n${bullets(found.near.slice(0, 5).map(quotedRow))}` : '';
  const groups = [['Past due', found.late], ['This week', found.week], ['Later', found.later], ['No date', found.undated]];
  for (const [name, items] of groups.filter(([, items]) => items.length || (items === found.week && texts))) {
    if (items.length) text += `\n\n${name}`;
    let count = 0;
    for (const item of items) {
      const row = `\n${shown.length + 1}. ${item.date ? `${item.date}: ` : ''}${short(item.title, 70)} (${short(item.label, 30)})` +
        `${item.needs ? `\n    ${short(item.needs, 150)}` : ''}${(item.notes ?? []).slice(0, 2).map(note => `\n    ⚠ ${short(note, 150)}`).join('')}`;
      if (text.length + row.length > (text.includes(texts) ? 3300 : 3300 - texts.length) || shown.length >= 40) break;
      text += row;
      shown.push(item);
      count += 1;
    }
    if (count < items.length) text += `\n… and ${items.length - count} more`;
    if (items === found.week) text += texts;
  }
  if (!texts && !groups.some(([, items]) => items.length)) text += '\n\nNothing to do that I know of.';
  const rest = [[found.practice, 'for practice'], [found.marked, 'with a mark already'], [found.other, 'in modules outside this trimester'],
    [found.far, 'due in more than five months']].filter(([many]) => many);
  if (rest.length) text += `${found.undated.length ? '' : '\n'}\nNot shown: ${rest.map(entry => entry.join(' ')).join(', ')}.`;
  const later = found.unchecked - Math.min(found.near.length, 5);
  if (later && texts) text += `\n\n${later} more date${later > 1 ? 's' : ''} in announcements and files. Ask Claude.`;
  else if (later) {
    text += `\n\n${found.unchecked} date${found.unchecked > 1 ? 's' : ''} found in announcements and files ${found.unchecked > 1 ? 'are' : 'is'} not checked. ` +
      `Ask Claude about ${found.unchecked > 1 ? 'them' : 'it'}.`;
  }
  return { text, shown };
}
// The morning message. `current` is false when the reading just failed.
function briefText(found, current) {
  const some = (title, items, row, most) => items.length ? [`${title}\n${bullets(items.slice(0, most).map(row))}` +
    `${items.length > most ? `\n… and ${items.length - most} more` : ''}`] : [];
  const named = ({ label, title, changed }) => `${short(label, 30)}: ${short(title, 60)}${changed ? ' (changed)' : ''}`;
  const age = found.days === 0 ? '' : `, ${found.days} day${found.days === 1 ? '' : 's'} ago`;
  const counts = [found.undated !== undefined && `Without a date on xSiTe: ${found.undated}.`, found.unchecked !== undefined && `Dates in texts, not checked: ${found.unchecked}.`];
  return [`${current ? `Good morning. xSiTe was read ${when(found.taken)}.` : `Not up to date: this is from ${when(found.taken)}${age}.`}\n` +
    `Email and lectures are not included.${found.gaps.length ? `\nNot read last time: ${short(found.gaps.join(', '), 200)}.` : ''}` +
    `${found.damaged ? '\nWhat Claude saved cannot be read, so it is missing here.' : ''}`,
  ...some('Was due since the last message', found.passed, ({ date, title, label }) => `${date}: ${short(title, 60)} (${short(label, 30)})`, 5),
  ...some('Due this week', found.week, ({ date, title, label, notes }) =>
    `${date}: ${short(title, 70)} (${short(label, 30)})${notes ? ' ⚠ see /todo' : ''}`, 10),
  ...some('Found in texts, not checked', found.near, quotedRow, 5),
  ...(found.more ? [`${found.more}${found.week.length || found.near.length ? ' more' : ''} due this week: /todo`] : []),
  ...some('New announcements', found.news, named, 8), ...some('New files', found.files, named, 8),
  ...(counts.some(Boolean) ? [counts.filter(Boolean).join(' ')] : [])].join('\n\n');
}
const inRows = (all, size) => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, i * size + size));
const OLD = 'That button has expired. Send /todo or /files, or type what you want.';
// What the server says to a model is not what the owner needs to read.
const PLAIN = {
  LOGIN_REQUIRED: 'Signed out. Tap Sign in.',
  WAITING_FOR_CODE: 'Signed out. Have your Authenticator code ready, then tap Sign in.',
  LOGIN_BLOCKED: 'Signed out, and sign-in is blocked. It has to be fixed on the server.',
};
const chunks = text => text.match(/[\s\S]{1,3800}/g) ?? [''];
const bullets = lines => lines.map(text => `• ${text}`).join('\n');
const refreshWords = result => result.state === 'running' ? 'xSiTe is taking very long. See /xsite later.' :
  result.state === 'done' ? `Read xSiTe.${result.problems?.length ? ` These did not work:\n${bullets(result.problems)}` : ''}` :
  result.error === 'LOGIN_REQUIRED' ? 'xSiTe needs you to sign in: /xsite' :
  result.error === 'WAITING_FOR_CODE' ? 'xSiTe needs your Authenticator code to sign in: /xsite' :
  `Refresh failed: ${result.message}`;

export function createBot({ telegram, xsite, userId, download, now = Date.now, report = () => {},
  pause = () => delay(30_000) }) {
  const buttons = new Map(); // Short keys, because a button holds only 64 bytes.
  let count = 0;
  const born = now().toString(36); // Buttons from before a restart must not mean something else.
  const keep = value => {
    const key = `${born}-${(++count).toString(36)}`;
    buttons.set(key, value);
    if (buttons.size > 500) buttons.delete(buttons.keys().next().value);
    return key;
  };
  let codeWanted = 0;

  const say = async (chat_id, text, rows) => {
    const parts = chunks(text);
    for (const [i, part] of parts.entries()) {
      await telegram('sendMessage', { chat_id, text: part,
        ...(rows && i === parts.length - 1 && { reply_markup: { inline_keyboard: rows } }) });
    }
  };

  // A menu replaces the message whose button was tapped, so browsing does not fill the chat.
  async function menu(chat, message, text, rows) {
    if (message === undefined) return say(chat, text, rows);
    await telegram('editMessageText', { chat_id: chat, message_id: message, text,
      reply_markup: { inline_keyboard: rows ?? [] } }).catch(() => say(chat, text, rows));
  }
  const fileButton = (entry, number, words) => {
    const code = entry.label && codeOf(entry.module);
    const where = [entry.label, place(entry.folder)].filter(Boolean).join('\n📁 ');
    return [button(short(`${number ? `${number}. ` : ''}${code ? `${code} · ` : ''}${entry.title}`),
      `get|${keep({ module: entry.module, file: entry.file, where, words })}`)];
  };

  const moduleButton = entry => [button(short(`${entry.favourite ? '❤️ ' : ''}${entry.label}`), `mod|${keep(entry)}`)];

  async function results(chat, { words, module, from, all }, message) {
    const found = await xsite.find({ query: words, from, ...(module && { module }), ...(all && { all }) });
    if (found.missing) {
      const { unit, number, has, label, module: only, words: rest } = found.missing;
      const choices = has.map(at => button(`${unit} ${at}`,
        `pick|${keep({ words: rest.replace(new RegExp(`\\b${unit}\\b`), `${unit} ${at}`), module: only, from: 0 })}`));
      return menu(chat, message, `📘 ${label}\n\nNo file for ${unit} ${number} on xSiTe. It has these:`,
        inRows(choices, 3));
    }
    if (!found.total) {
      return say(chat, /^(hi|hello|hey|help|thanks|thank you|ok|start)\b/i.test(words) ? HELP :
        `No file matches "${short(words)}". I only find files: ask Claude questions.\n\n${HELP}`);
    }
    const go = (text, to) => button(text, `pick|${keep({ words, module, from, all, ...to })}`);
    const rest = found.elsewhere ? [[go(`Other modules (${found.elsewhere})`, { all: true, from: 0 })]] : [];
    const close = found.taken ? `Nothing for "${short(words)}". Closest, for "${short(found.taken)}"` : found.loose ? 'No exact match. Closest' : null;
    if (!module && found.total > found.files.length && found.modules.length > 1) {
      return menu(chat, message, `${close ? `${close}: ` : ''}${found.total} files for "${short(words)}". Which module?`,
        [...found.modules.map(entry => [go(`${short(entry.label, 34)} (${entry.count})`, { module: entry.module })]), ...rest]);
    }
    const { sorted, text } = listing(found.files, from);
    const next = from + found.files.length;
    const turns = [...(module ? [go('‹ Modules', { module: undefined, from: 0 })] : []),
      ...(from ? [go('Previous', { from: Math.max(0, from - 8) })] : []), ...(next < found.total ? [go('More', { from: next })] : [])];
    const range = found.total > found.files.length ? ` (${from + 1} to ${next} of ${found.total})` : '';
    await menu(chat, message, `${close ?? 'Tap one to get it'}${range}:\n\n${text}`,
      [...sorted.map((entry, i) => fileButton(entry, from + i + 1, words)), ...(turns.length ? [turns] : []), ...rest]);
  }

  const signedIn = chat => say(chat, 'Signed in to xSiTe.', [[button('Refresh now', 'refresh')]]);

  async function signIn(chat) {
    await say(chat, 'Signing in to xSiTe...');
    const result = await xsite.login({});
    if (result.state === 'signed_in') return signedIn(chat);
    codeWanted = now() + CODE_TIME;
    await say(chat, `${result.message || 'SIT asks for a code.'}\n\nReply with the code. It is not kept.`);
  }

  // Said only after the message was sent, so a warning is never lost.
  const told = async problems => { if (problems?.length) await xsite.health({ told: problems }); };

  // Waits for a refresh that takes longer than one call.
  async function finished(result) {
    for (let tries = 0; result.state === 'running' && tries < 60; tries += 1) {
      await pause();
      const { state, last } = await xsite.status({});
      if (state !== 'busy' && last) result = last;
    }
    return result;
  }

  async function refresh(chat) {
    await say(chat, 'Reading xSiTe, this takes some minutes...');
    const result = await xsite.refresh({});
    if (result.state === 'running') await say(chat, 'Still reading. I will tell you when it is done.');
    const done = await finished(result);
    await say(chat, refreshWords(done));
    await told(done.problems);
  }

  // Deletes the messages with these ids, newest first. Telegram refuses a whole group when one of them is over 48 hours
  // old, so a refused group is halved until that point is found. False when it was reached.
  async function wipe(chat_id, ids) {
    try {
      await telegram('deleteMessages', { chat_id, message_ids: ids });
      return true;
    } catch {
      if (ids.length === 1) return false;
      const half = Math.ceil(ids.length / 2);
      return await wipe(chat_id, ids.slice(0, half)) && wipe(chat_id, ids.slice(half));
    }
  }
  let clearedTo = 0;

  const actions = {
    // Everything in the chat, also what the booking bot said: they share it. The files stay on the server.
    async clear(chat, _, __, last) {
      const lowest = Math.max(clearedTo, last - 1000);
      if (!await wipe(chat, [last])) return say(chat, 'Telegram did not let me clear the chat. Try again later.');
      for (let top = last - 1; top > lowest; top -= 100) {
        if (!await wipe(chat, Array.from({ length: Math.min(100, top - lowest) }, (_, i) => top - i))) break;
      }
      clearedTo = last;
      await say(chat, 'Cleared. Messages over two days old stay: Telegram lets only you delete those.');
    },
    start: chat => say(chat, HELP),
    refresh,
    signin: signIn,
    async xsite(chat) {
      // Checking opens a browser and loads xSiTe, which takes a while, so say something first.
      const waiting = (await telegram('sendMessage', { chat_id: chat, text: 'Checking xSiTe…' }))?.message_id;
      const { state, last, message, error, health, auto } = await xsite.status({}).catch(async error => {
        if (waiting) await telegram('deleteMessage', { chat_id: chat, message_id: waiting }).catch(() => {});
        throw error;
      });
      const words = { active: 'Signed in.', renewed: 'Signed in.', busy: 'Busy reading or signing in.',
        none: 'Not signed in.', expired: 'Signed out.' }[state] ?? `Session: ${state}.`;
      const out = ['none', 'expired'].includes(state);
      const taken = health?.split('\n').find(text => text.startsWith('Last full reading'));
      const read = out ? `${taken ? `\n${taken}` : ''}\nYour saved files still work: /files` : health ? `\n\n${health}` : !last ? '' :
        last.state === 'done' ? `\nLast read: ${when(last.at)}` : `\n${refreshWords(last)}`;
      await menu(chat, waiting, `xSiTe: ${auto ? 'Signed out for now. It signs in by itself when there is something to read.' : PLAIN[error] ?? words + (message ? `\n${message}` : '')}${read}`,
        state === 'busy' ? [] : [[out && !auto ? button('Sign in', 'signin') : button('Refresh', 'refresh')]]);
    },
    async todo(chat, _, message) {
      const found = await xsite.todo({});
      const { text, shown } = todoList(found);
      const ticks = shown.map(({ key }, i) => button(`✓ ${i + 1}`, `tick|${keep({ key, on: true })}`));
      const files = shown.flatMap(({ module, file, label }, i) => file ?
        [button(`📄 ${i + 1}`, `get|${keep({ module, file, where: label })}`)] : []);
      await menu(chat, message, text, [...inRows(ticks, 5), ...inRows(files, 5),
        ...(found.ticked.length ? [[button(`Ticked off (${found.ticked.length})`, 'ticked')]] : [])]);
    },
    // Only this bot can tick: the server refuses a model.
    async tick(chat, key, message) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, OLD);
      await xsite.tick(entry);
      await actions[entry.on ? 'todo' : 'ticked'](chat, undefined, message);
    },
    async ticked(chat, _, message) {
      const { ticked } = await xsite.todo({});
      await menu(chat, message, ticked.length ? 'Ticked off. Tap one to put it back.' : 'Nothing is ticked off.', [
        ...ticked.map(({ key, title, label }) => [button(short(`↩ ${codeOf(label) ? `${label} · ` : ''}${title}`), `tick|${keep({ key, on: false })}`)]),
        [button('‹ Back', 'todo')]]);
    },
    async files(chat, _, message) {
      const { saved, recent, modules } = await xsite.shelf({});
      const older = modules.filter(entry => entry.focus === false).length;
      const rows = [
        ...(saved.length ? [[button(`⭐ Saved (${saved.length})`, 'list|saved')]] : []),
        ...(recent.length ? [[button('🕘 Recent', 'list|recent')]] : []),
        ...modules.filter(entry => entry.focus !== false).map(moduleButton),
        ...(older ? [[button(`Other modules (${older})`, 'older')]] : []),
        ...(modules.length > 1 ? [[button('🤍 Choose favourites', 'hearts')]] : []),
      ];
      await menu(chat, message, rows.length ? 'Your files' :
        'No files yet. Ask Claude to download a module, then try again.', rows);
    },
    async older(chat, _, message) {
      const { modules } = await xsite.shelf({});
      await menu(chat, message, 'Other modules',
        [...modules.filter(entry => entry.focus === false).map(moduleButton), [button('‹ Back', 'files')]]);
    },
    // One list to add and remove favourites: a tap changes the heart.
    async hearts(chat, _, message) {
      const { modules } = await xsite.shelf({});
      await menu(chat, message, 'Tap to add or remove a favourite. Searches and /files show favourites first.',
        [...modules.toSorted((a, b) => a.label < b.label ? -1 : 1).map(({ module, label, favourite }) =>
          [button(short(`${favourite ? '❤️' : '🤍'} ${label}`), `heart|${keep({ module, on: !favourite })}`)]), [button('‹ Done', 'files')]]);
    },
    async heart(chat, key, message) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, OLD);
      await xsite.favourite(entry);
      await actions.hearts(chat, undefined, message);
    },
    // Words instead of a command: the files they fit. Many of them in several modules: first ask which module.
    find: (chat, words) => results(chat, { words, from: 0 }),
    async pick(chat, key, message) {
      const entry = buttons.get(key);
      return entry ? results(chat, entry, message) : say(chat, OLD);
    },
    async list(chat, which, message) {
      const found = (await xsite.shelf({}))[which === 'saved' ? 'saved' : 'recent'];
      await menu(chat, message, which === 'saved' ? '⭐ Saved' : '🕘 Recent',
        [...found.slice(0, 40).map(entry => fileButton(entry)), [button('‹ Back', 'files')]]);
    },
    async mod(chat, key, message) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, OLD);
      const files = await xsite.catalog({ module: entry.module });
      const rows = ORDER.map(category => [category, files.filter(file => file.category === category).length])
        .filter(([, count]) => count)
        .map(([category, count]) => [button(`${category} (${count})`, `cat|${keep({ ...entry, key, category, from: 0 })}`)]);
      await menu(chat, message, entry.label,
        [...rows, [button('‹ Back', entry.focus === false ? 'older' : 'files'), button('Check for new files', `down|${key}`)]]);
    },
    async cat(chat, key, message) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, OLD);
      const files = (await xsite.catalog({ module: entry.module }))
        .filter(file => file.category === entry.category);
      const page = files.slice(entry.from, entry.from + PAGE);
      const turn = (text, from) => button(text, `cat|${keep({ ...entry, from })}`);
      const { sorted, text } = listing(page, entry.from);
      await menu(chat, message, `${entry.label}\n${entry.category}\n\n${text}`, [
        ...sorted.map((file, i) => fileButton({ module: entry.module, ...file }, entry.from + i + 1)),
        [button('‹ Back', `mod|${entry.key}`),
          ...(entry.from ? [turn('Previous', entry.from - PAGE)] : []),
          ...(entry.from + PAGE < files.length ? [turn('More', entry.from + PAGE)] : [])],
      ]);
    },
    async down(chat, key) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, OLD);
      await say(chat, 'Checking xSiTe for new files...');
      const done = await xsite.download({ module: entry.module });
      await say(chat, done.map(({ state, added, failed = [] }) => state !== 'ok' ? 'Could not read the files. Try again later.' :
        `${added ? `${added} new file${added === 1 ? '' : 's'}.` : 'No new files.'}` +
        `${failed.length ? ` ${failed.length} could not be downloaded.` : ''}`).join('\n') || 'This module is closed.');
    },
    async get(chat, key) {
      const wanted = buttons.get(key);
      if (!wanted) return say(chat, OLD);
      const { name, data } = await xsite.file({ module: wanted.module, file: wanted.file,
        ...(wanted.words && { words: wanted.words }) });
      await telegram('sendDocument', { chat_id: chat, document: { name, bytes: Buffer.from(data, 'base64') },
        ...(wanted.where && { caption: `📘 ${wanted.where}` }) });
    },
  };

  Object.assign(actions, uploads({ xsite, download, buttons, keep, menu, button, expired: chat => say(chat, OLD) }));

  const busy = new Set();
  async function handle(update) {
    const press = update.callback_query;
    const message = press?.message ?? update.message;
    const sender = (press ?? update.message)?.from;
    if (!message) return;
    // One owner. Everyone else gets no reply at all.
    if (sender?.id !== userId) return report(new Error(`Ignored user ${sender?.id}: not TELEGRAM_USER_ID.`));
    if (message.chat?.type !== 'private') return;
    const chat = message.chat.id;
    if (press) await telegram('answerCallbackQuery', { callback_query_id: press.id }).catch(() => {});
    const text = update.message?.text?.trim() ?? '';
    let [kind, value] = press ? press.data.split('|') : [];
    try {
      const digits = text.replace(/\s/g, '');
      const wanted = codeWanted > now();
      // Six digits are a code even when none is wanted, and never stay in the chat. Four may be a module, like 1103.
      if (!press && /^\d+$/.test(digits) && digits.length <= 10 && digits.length >= (wanted ? 4 : 6)) {
        codeWanted = 0;
        await telegram('deleteMessage', { chat_id: chat, message_id: message.message_id }).catch(() => {});
        try {
          if (!wanted) throw new XsiteError('NO_CODE_WANTED', 'No sign-in is waiting for a code.');
          await xsite.code({ code: digits });
        } catch (error) {
          if (!(error instanceof XsiteError)) throw error;
          return await say(chat, error.message, [[button('Sign in', 'signin')]]);
        }
        return await signedIn(chat);
      }
      if (!press && text.startsWith('/')) kind = text.slice(1).split(/[\s@]/)[0];
      else if (message.document && !press) [kind, value] = ['document', keep({ document: message.document, caption: message.caption })];
      else if (!press) [kind, value] = text ? ['find', text] : ['start'];
      const action = Object.hasOwn(actions, kind) ? actions[kind] : kind === 'x' ? null : actions.start;
      const once = `${kind}|${value}`;
      if (!action || busy.has(once)) return;
      busy.add(once);
      try {
        await action(chat, value, press && message.message_id, message.message_id);
      } finally {
        busy.delete(once);
      }
    } catch (error) {
      if (!(error instanceof XsiteError)) report(error);
      const words = PLAIN[error.code] ?? (error instanceof XsiteError ? error.message : 'Something went wrong.');
      await say(chat, words, ['LOGIN_REQUIRED', 'WAITING_FOR_CODE'].includes(error.code) ?
        [[button('Sign in', 'signin')]] : undefined).catch(report);
    }
  }

  // The daily reading of xSiTe, and at most one message about it: a new problem or what the reading needs from you, then
  // the brief. On Mondays it always says that it works, so that silence for over a week means something is wrong.
  let reading = false; // Meanwhile a message from the automatic sign-in waits, to go into this one.
  async function daily(chat) {
    reading = true;
    try {
      const result = await xsite.refresh({}).then(finished).catch(error => {
        report(error);
        return { state: 'failed', message: error.message };
      });
      const done = result.state === 'done';
      const problems = done ? result.fresh ?? [] : [];
      const found = done ? null : await quietly(() => xsite.notice({}));
      const brief = await quietly(() => xsite.brief({}));
      const monday = new Date(now() + 8 * 3_600_000).getUTCDay() === 1;
      const parts = [
        ...(problems.length ? [`xSiTe was read, but this stopped working:\n${bullets(problems)}`] :
          !done ? [found?.text ?? refreshWords(result)] : monday ? [`Weekly check. ${await xsite.health({})}`] : []),
        ...(brief ? [briefText(brief, done)] : [])];
      if (!parts.length) return;
      const signIn = !done && (found?.signIn ?? ['LOGIN_REQUIRED', 'WAITING_FOR_CODE'].includes(result.error));
      const rows = [...(signIn ? [[button('Sign in', 'signin')]] : []), ...(brief ? [[button('Open the list', 'todo')]] : [])];
      await say(chat, parts.join('\n\n'), rows.length ? rows : undefined);
      // Only now, so that nothing is lost when Telegram did not take the message.
      if (found) noticed = found.id;
      await quietly(() => told(problems));
      if (found) await quietly(() => xsite.notice({ seen: found.id }));
      if (brief) await quietly(() => xsite.brief({ sent: brief.key }));
    } catch (error) {
      report(error);
      await say(chat, `The daily xSiTe check failed: ${error.message}`);
    } finally {
      reading = false;
    }
  }
  // After a start later than the daily reading: its message, if it was never sent. It reads nothing, so it signs in nowhere.
  async function missed(chat) {
    const brief = await quietly(() => xsite.brief({}));
    if (!brief) return;
    await say(chat, briefText(brief, brief.days === 0), [[button('Open the list', 'todo')]]);
    await quietly(() => xsite.brief({ sent: brief.key }));
  }
  // The rest of the message is worth sending without this part.
  const quietly = async ask => {
    try {
      return await ask();
    } catch (error) {
      report(error);
      return null;
    }
  };

  // A message from the server's automatic sign-in. Acknowledged after sending, so it is not lost.
  let noticed;
  async function notices(chat) {
    if (reading) return;
    const found = await xsite.notice({});
    if (!found || reading) return;
    if (found.id !== noticed) {
      await say(chat, found.text, found.signIn ? [[button('Sign in', 'signin')]] : undefined);
      noticed = found.id;
    }
    await xsite.notice({ seen: found.id });
  }

  return { handle, daily, missed, notices };
}

// Milliseconds until the next time it is `hour` o'clock in Singapore.
export function untilHour(hour, now = Date.now()) {
  const day = 86_400_000;
  const target = (hour - 8) * 3_600_000;
  return (((target - now) % day) + day) % day || day;
}
