#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { unlock } from '../core/login.js';
import { deadlines, list, open, search } from '../core/library.js';
import { isCurrent } from '../core/modules.js';
import { check, login, modules, signOut, sync } from '../core/session.js';

const USAGE = `Usage: xsite <command>
  login [--show]   sign in; a code, if asked, is typed here (or in a window with --show)
  status           is the saved session still good?
  watch [minutes]  check again and again until it expires (default 30)
  modules [--all] [--json]  your current modules, or every one
  sync [module]    fetch details, files and forums, current trimester unless --term says otherwise
  search <words>   find text in what was synced [--term] [--module] [--type brief,file] [--since] [--limit]
  list [module]    what was synced [--term] [--type]
  open <ref>       one result in full [--offset]
  deadlines        dates set in xSiTe [--term] [--module]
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
const flags = () => parseArgs({ args: options, allowPositionals: true, options: Object.fromEntries(
  ['term', 'module', 'type', 'since', 'limit', 'offset'].map(name => [name, { type: 'string' }])) });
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
  async sync() {
    const { values, positionals } = flags();
    const { modules: done } = await sync({ term: values.term, module: positionals.join(' '),
      progress: (at, all) => console.log(`Module ${at + 1} of ${all}...`) });
    for (const { name, added, kept, problems } of done) {
      console.log(`${name}: ${added} new files, ${kept} already there` +
        `${problems.length ? `. Not fully read: ${problems.join(', ')}` : ''}`);
    }
  },
  async search() {
    const { values, positionals } = flags();
    console.log(await search({ ...values, types: values.type?.split(','), query: positionals.join(' ') }));
  },
  async list() {
    const { values, positionals } = flags();
    console.log(await list({ ...values, types: values.type?.split(','), module: positionals.join(' ') }));
  },
  async open() {
    const { values, positionals } = flags();
    console.log(await open({ ref: positionals[0], offset: values.offset }));
  },
  async deadlines() {
    console.log(await deadlines(flags().values));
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
