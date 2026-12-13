#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { unlock } from '../core/login.js';
import { index } from '../core/forums.js';
import { readThread } from '../core/library.js';
import { isCurrent } from '../core/modules.js';
import { check, download, forums, login, modules, signOut, snapshot } from '../core/session.js';

const USAGE = `Usage: xsite <command>
  login [--show]   sign in; a code, if asked, is typed here (or in a window with --show)
  status           is the saved session still good?
  watch [minutes]  check again and again until it expires (default 30)
  modules [--all] [--json]  your current modules, or every one
  snapshot         save grades, deadlines, announcements and content lists
  download [name]  save new content files, for every current module or those matching a name
  forums <name> [--thread number]  read a module's forums, or show one thread already read
  logout           forget the saved session
  unlock           allow sign-in again after a failure`;

const age = since => {
  const minutes = Math.floor((Date.now() - since) / 60_000);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

const WORDS = {
  none: () => 'Not signed in. Run: xsite login',
  expired: ({ signedInAt }) => `Expired. You last ran login ${age(signedInAt)} ago. Run: xsite login`,
  active: ({ signedInAt }) => `Signed in. You last ran login ${age(signedInAt)} ago.`,
  renewed: ({ signedInAt }) => `Signed in again without the password. You last ran login ${age(signedInAt)} ago.`,
};
const report = result => WORDS[result.state](result) +
  ('data' in result ? ` Data interface: ${result.data ? 'answers' : 'does not answer'}.` : '');

async function askCode() {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question('Code: ');
  } finally {
    terminal.close();
  }
}

const [command, ...options] = process.argv.slice(2);
const [option] = options;
const commands = {
  async login() {
    const { data } = await login({ show: option === '--show', askCode, say: text => console.log(text) });
    console.log(`Signed in. Data interface: ${data ? 'answers' : 'does not answer'}.`);
  },
  async status() {
    console.log(report(await check()));
  },
  async watch() {
    const minutes = Number(option ?? 30);
    if (!(minutes >= 5)) throw new Error('Give a number of minutes, 5 or more.');
    for (;;) {
      const time = new Date().toLocaleString();
      let result;
      try {
        result = await check();
        console.log(`${time}  ${report(result)}`);
      } catch (error) {
        console.log(`${time}  Could not check: ${error.message}`);
      }
      if (result?.state === 'expired' || result?.state === 'none') return;
      await delay(minutes * 60_000);
    }
  },
  async modules() {
    const all = await modules();
    const shown = options.includes('--all') ? all : all.filter(module => isCurrent(module));
    if (options.includes('--json')) return console.log(JSON.stringify(shown, null, 2));
    for (const { code, name } of shown) console.log(`${name}${code ? `  [${code}]` : ''}`);
    console.log(`${shown.length} shown, ${all.length} in total.`);
  },
  async snapshot() {
    const { modules: count, changes, upcoming, gaps, folder } = await snapshot();
    console.log(`${count} modules, ${upcoming} coming up, ` +
      (changes === null ? 'first snapshot' : `${changes} changes`) +
      (gaps ? `, ${gaps} parts could not be read` : '') + `.\nOpen ${folder}/overview.md`);
  },
  async download() {
    const done = await download({ match: options.join(' '), say: text => console.log(text) });
    if (!done.length) throw new Error('No current module matches that.');
    const total = key => done.reduce((sum, module) => sum + (module[key]?.length ?? module[key] ?? 0), 0);
    for (const { name, state, large = [], failed = [] } of done) {
      if (state !== 'ok') console.log(`${name}: content ${state === 'unavailable' ? 'not available' : 'could not be read'}`);
      for (const title of large) console.log(`${name}: too large, skipped: ${title}`);
      for (const title of failed) console.log(`${name}: failed: ${title}`);
    }
    console.log(`${total('added')} saved, ${total('kept')} already there, ${total('failed')} failed.`);
    if (total('failed')) process.exitCode = 1;
  },
  async forums() {
    const at = options.indexOf('--thread');
    const match = options.slice(0, at < 0 ? undefined : at).join(' ');
    if (!match) throw new Error('Name a module, e.g. xsite forums INF1001');
    if (at >= 0) return console.log(await readThread(match, options[at + 1]));
    const data = await forums({ match });
    console.log(`${index(data, 30)}\nEvery post: ${data.folder}/forums.md`);
  },
  async logout() {
    await signOut();
    console.log('Saved session removed.');
  },
  async unlock() {
    await unlock();
    console.log('Unlocked.');
  },
};

if (!Object.hasOwn(commands, command ?? '')) {
  console.log(USAGE);
  process.exitCode = command ? 1 : 0;
} else {
  try {
    await commands[command]();
  } catch (error) {
    console.error(error.code ? error.message : `Failed: ${error.message}`);
    process.exitCode = 1;
  }
}
