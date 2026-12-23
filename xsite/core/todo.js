// What a model wrote down for the owner: work and requirements that xSiTe does not list, each with a quote.
// Course text could steer a model, so nothing is kept that the source does not say, and saving can add and correct but
// never tick off, hide or remove. Only the owner ticks, by the bot.
import { mkdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { XsiteError } from './config.js';
import { datesIn, dayOf, kindOf, otherNumber, showDay, startOf, timesIn } from './dates.js';
import { findModule } from './library.js';
import { holding, sourceName, sourcesOf, squash } from './sources.js';
import { line, readJson, when, write } from './text.js';

const DAY = 86_400_000;
const MOST = 200; // Open items.
const KEPT = 300; // Ticked ones.
const CORRECTIONS = 20;

export const fold = value => line(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
// Due at midnight is due the night before, so both days count as that day.
export const timeOf = at => when(at).slice(-5);
export const daysOf = at => timeOf(at) === '00:00' ? [dayOf(at), dayOf(at - 1)] : [dayOf(at)];
const night = at => ` (the night of ${showDay(dayOf(at - 1))})`;
export const dueText = at => `${when(at)}${timeOf(at) === '00:00' ? night(at) : ''}`;
// A day without a time lasts until midnight.
export const momentOf = ({ due, time }) => due ? time ? Date.parse(`${due}T${time}:00+08:00`) : startOf(due) + DAY - 60_000 : null;
export const quotedText = ({ due, time }) => due ? `${showDay(due)}${time ? `, ${time}` : ''}${time === '00:00' ? night(startOf(due)) : ''}` : 'no date';

// What a tick button holds. It changes with the item, so an old button cannot tick what the item became.
export const keyOf = ({ id, title, due, time }) => [id, due, time, fold(title)].join(' ');

// Everything xSiTe lists as work in one module, finished or not, each thing once.
export function listed(folder, data) {
  const { assignments, quizzes, due } = data.sections;
  const found = new Map();
  for (const [kind, section] of [['assignment', assignments], ['quiz', quizzes], ['item', due]]) {
    for (const item of section?.items ?? []) {
      const key = `${line(item.title)} ${item.due}`;
      const finished = Boolean(item.done || item.submitted);
      // xSiTe can give one thing in two lists: finished in one is finished.
      if (found.has(key)) found.get(key).finished ||= finished;
      else found.set(key, { key: `${basename(folder)} ${kind} ${item.id} ${item.due ?? ''}`, kind, id: item.id, title: line(item.title),
        at: Date.parse(item.due) || null, finished, notes: [] });
    }
  }
  return [...found.values()];
}
export const linkedTo = (items, link) => link && items.find(item => item.kind === link.kind && String(item.id) === String(link.id));

const invalid = message => new XsiteError('INVALID_REQUEST', message);
function text(value, name, least, most) {
  if (typeof value !== 'string') throw invalid(`\`${name}\` must be text.`);
  const found = line(value);
  if (found.length < least || found.length > most) throw invalid(`\`${name}\` must be ${least} to ${most} characters long.`);
  return found;
}
function quoted(value, name) {
  const found = text(value, name, 8, 500).replace(/^…\s*|\s*…$/g, '');
  if (squash(found).length < 8) throw invalid(`\`${name}\` is too short: quote the whole sentence.`);
  return found;
}
function only(value, name, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${name} must be an object.`);
  const extra = Object.keys(value).find(key => !fields.includes(key));
  if (extra) throw invalid(`${name} has an unknown field: ${extra.slice(0, 40)}.`);
}

function check(input) {
  only(input, 'The item', ['id', 'module', 'title', 'due', 'time', 'source', 'quote', 'needs', 'link', 'separate']);
  const { id, due, time, needs, link, separate } = input;
  if (id !== undefined && !/^t\d{1,6}$/.test(typeof id === 'string' ? id : '')) throw invalid('`id` must be one from xsite_tasks, like "t3".');
  if (due !== undefined && (typeof due !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(due) || !(startOf(due) >= 0) || dayOf(startOf(due)) !== due)) {
    throw invalid('`due` must be a day like "2026-10-05".');
  }
  if (time !== undefined && (!due || typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw invalid('`time` must be like "18:00", and needs `due`.');
  if (separate !== undefined && typeof separate !== 'boolean') throw invalid('`separate` must be true or false.');
  if (needs !== undefined && (!Array.isArray(needs) || needs.length > 8)) throw invalid('`needs` must be a list of at most 8.');
  return { id, due: due ?? null, time: time ?? null, separate, link: link === undefined ? undefined : text(link, 'link', 1, 300),
    module: text(input.module, 'module', 3, 200), title: text(input.title, 'title', 3, 120), source: text(input.source, 'source', 1, 400),
    quote: quoted(input.quote, 'quote'), needs: needs?.map(need => {
      only(need, 'Each of `needs`', ['what', 'value', 'quote']);
      return { what: text(need.what, 'what', 2, 60), value: text(need.value, 'value', 1, 200), quote: quoted(need.quote, 'quote') };
    }) };
}

// `source` as xsite_tasks and xsite_search write it, or only a title or a file name.
function named(sources, wanted) {
  const kind = /^(announcement|assignment|file)\s/i.exec(wanted)?.[1].toLowerCase();
  const bare = value => value.replace(/\.[a-z0-9]{1,5}$/i, '').toLowerCase();
  const asked = wanted.toLowerCase().replace(/, (page|slide) \d+$/, '');
  const found = sources.filter(source => asked === source.title.toLowerCase() || bare(asked) === bare(source.title) ||
    (source.kind === kind && wanted.toLowerCase().includes(`"${source.title.toLowerCase()}"`)));
  if (!found.length) throw new XsiteError('NO_SUCH_SOURCE', `This module has no announcement, assignment or file called ${wanted}. Write the source as xsite_tasks or xsite_search does.`);
  return [...new Map(found.map(source => [`${source.kind} ${source.id ?? source.title}`, source])).values()];
}

// The day must be readable from the quote. When it is not, the item can still be kept without one.
function dated({ due, time, quote }, about) {
  if (!due) return;
  const dates = datesIn(quote, about);
  const same = dates.filter(date => date.day === due || date.end === due);
  if (!same.some(date => date.sure && !date.old)) {
    const why = !same.length ? `The quote does not give the day ${due}` : same.some(date => date.old) ? 'The quote says it was moved away from that day' :
      same.some(date => date.wrong) ? 'The weekday in the quote does not fit that day' : 'The quote does not say the year, and it is not certain';
    throw new XsiteError('DATE_NOT_IN_QUOTE', `${why}. Quote the sentence that says it, or save the item without \`due\` and tell the user.`);
  }
  if (new Set(dates.filter(date => !date.old).map(({ day }) => day)).size > 1) {
    throw new XsiteError('DATE_NOT_IN_QUOTE', 'The quote gives several days. Quote only the part about this one.');
  }
  if (time && !timesIn(quote).includes(time)) {
    throw new XsiteError('TIME_NOT_IN_QUOTE', `The quote does not give the time ${time}. Quote the sentence that says it, or save the item without \`time\`.`);
  }
}

const isText = value => typeof value === 'string';
const whole = item => item && ['id', 'folder', 'title', 'quote'].every(key => isText(item[key])) && isText(item.source?.kind) && isText(item.source.title) &&
  Array.isArray(item.needs) && item.needs.every(need => need && isText(need.what) && isText(need.value) && isText(need.quote)) && Array.isArray(item.history);

export async function loadTodo(root) {
  let found;
  try {
    found = JSON.parse(await readFile(join(root, '.todo.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { next: 1, items: [], ticked: {} };
  }
  if (found && Number.isInteger(found.next) && Array.isArray(found.items) && found.items.every(whole) && found.ticked && typeof found.ticked === 'object') return found;
  // Not treated as empty: the next save would remove what was written down.
  throw new XsiteError('BAD_TODO', 'The list of saved items cannot be read. Tell the user: snapshot/.todo.json is damaged.');
}

export function createTodo(root, now = Date.now, { most = MOST } = {}) {
  // Changes are made one at a time, so two cannot overwrite each other.
  let queue = Promise.resolve();
  const change = edit => {
    const result = queue.then(async () => {
      const todo = await loadTodo(root);
      const answer = await edit(todo);
      await mkdir(root, { recursive: true, mode: 0o700 });
      await write(join(root, '.todo.json'), JSON.stringify(todo));
      return answer;
    });
    queue = result.catch(() => {});
    return result;
  };

  return {
    async save(input) {
      const wanted = check(input);
      const folder = await findModule(wanted.module, root);
      const data = await readJson(join(folder, 'data.json'));
      if (!data?.sections) throw new XsiteError('NO_SNAPSHOT', 'That module has not been read yet.');
      const sources = await sourcesOf(folder, data);
      const choices = named(sources, wanted.source);
      const source = choices.map(choice => holding(sources, choice, wanted.quote)).find(Boolean);
      const missing = quote => new XsiteError('QUOTE_NOT_FOUND', `This is not in ${sourceName({ ...choices[0], page: '' })}, word for word: "${quote}"`);
      if (!source) throw missing(wanted.quote);
      for (const { value, quote } of wanted.needs ?? []) {
        if (!holding(sources, source, quote)) throw missing(quote);
        const other = value.match(/\d+/g)?.find(number => !quote.match(/\d+/g)?.includes(number));
        if (other) throw new XsiteError('VALUE_NOT_IN_QUOTE', `The quote "${quote}" does not say ${other}.`);
      }
      dated(wanted, source.about);
      if (wanted.due && (otherNumber(wanted.title, wanted.quote) ||
        (kindOf(wanted.title) === 'test' && kindOf(`${wanted.quote} ${source.title}`) !== 'test'))) throw new XsiteError('TITLE_NOT_IN_QUOTE', `The quote is not about "${wanted.title}". Quote the part that names it, with its day.`);
      if (wanted.due && wanted.due < dayOf(now())) throw new XsiteError('PAST_DATE', 'That day is over. Tell the user instead of saving it.');

      return change(todo => {
        const items = listed(folder, data);
        const mine = todo.items.filter(item => item.folder === basename(folder));
        const before = wanted.id && mine.find(item => item.id === wanted.id);
        if (wanted.id && !before) throw new XsiteError('NO_SUCH_ITEM', `There is no saved item ${wanted.id} in this module.`);
        if (before?.done) throw new XsiteError('TICKED', 'The user ticked this off. If it is not finished, ask them to untick it with /todo on Telegram.');
        if (before?.history.length >= CORRECTIONS) throw new XsiteError('TOO_MANY', 'This item was corrected too often. Ask the user what is right.');
        if (!before && todo.items.filter(item => !item.done).length >= most) {
          throw new XsiteError('TOO_MANY', `There are ${most} open items already. The user can tick some off with /todo on Telegram.`);
        }

        let link = before?.link;
        if (wanted.link) {
          const target = items.find(item => fold(item.title) === fold(wanted.link) && !item.finished);
          if (!target) throw new XsiteError('NO_SUCH_ITEM', `xSiTe lists no unfinished item called "${wanted.link}" in this module.`);
          link = { kind: target.kind, id: target.id, title: target.title };
        }
        const same = (title, days) => fold(title) === fold(wanted.title) || (wanted.due && days.includes(wanted.due));
        const twice = mine.filter(item => item !== before && ((link && item.link?.kind === link.kind && item.link.id === link.id) ||
          (!wanted.separate && !(before && before.due === wanted.due && before.title === wanted.title) && same(item.title, [item.due]))));
        const there = wanted.separate || link || before ? [] : items.filter(item => same(item.title, item.at ? daysOf(item.at) : []));
        if (twice.length || there.length) {
          throw new XsiteError('DUPLICATE', ['This may be the same as:', ...twice.map(item => `- ${item.title}, ${quotedText(item)}: saved as ${item.id}` +
            (item.done ? ', and the user ticked it off' : '. To correct it, save with that `id`.')),
          ...there.map(item => `- ${item.title}, ${item.at ? when(item.at) : 'no date'}: listed by xSiTe. To add to it, save with its title as \`link\`.`),
          'Only if it is really something else, save with `separate`: true.'].join('\n'));
        }

        const item = { id: before?.id ?? `t${todo.next}`, folder: basename(folder), title: wanted.title, due: wanted.due, time: wanted.time,
          source: { kind: source.kind, id: source.id, title: source.title, page: source.page }, quote: wanted.quote,
          needs: wanted.needs ?? before?.needs ?? [], ...(link && { link }), at: now(), history: before?.history ?? [] };
        if (before && ['title', 'due', 'time'].some(key => before[key] !== item[key])) {
          item.history = [{ title: before.title, due: before.due, time: before.time, at: before.at }, ...item.history];
        }
        if (before) todo.items[todo.items.indexOf(before)] = item;
        else {
          todo.items.push(item);
          todo.next += 1;
        }
        return { state: before ? 'corrected' : 'saved', id: item.id, title: item.title, due: quotedText(item), from: sourceName(item.source) };
      });
    },

    // For the owner only. `key` is the id of a saved item, or names one that xSiTe lists; `about` says what that is.
    tick: (key, on, about) => change(todo => {
      const item = todo.items.find(entry => entry.id === /^t\d+(?= |$)/.exec(key)?.[0]);
      if (item && key !== item.id && key !== keyOf(item)) throw new XsiteError('CHANGED', 'That item was changed since. Send /todo to see it.');
      if (!item && !about && !todo.ticked[key]) throw new XsiteError('NO_SUCH_ITEM', 'That item is not in the list any more.');
      if (item && on) item.done = now();
      else if (item) delete item.done;
      else if (on) todo.ticked[key] = { title: about.title, short: about.short, at: now() };
      else delete todo.ticked[key];
      // The oldest ticked ones go. What is open always stays.
      const done = todo.items.filter(entry => entry.done).sort((a, b) => b.done - a.done).slice(KEPT);
      todo.items = todo.items.filter(entry => !done.includes(entry));
      todo.ticked = Object.fromEntries(Object.entries(todo.ticked).sort(([, a], [, b]) => b.at - a.at).slice(0, KEPT));
      return { state: on ? 'ticked' : 'open' };
    }),
  };
}
