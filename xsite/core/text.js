// Shared by everything that writes readable files.
import { readFile, rename, writeFile } from 'node:fs/promises';

export const when = date => date ? new Date(date).toLocaleString('en-SG', {
  timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}) : 'no date';

export const line = value => String(value ?? '').replace(/\s+/g, ' ').trim();
export const quote = value => value.split('\n').map(part => `> ${part}`).join('\n');

// A missing or damaged file is `fallback`: the next refresh writes it again. Formulas in text saved by an earlier
// version are made readable on the way in.
export const readJson = (file, fallback = null) => readFile(file, 'utf8')
  .then(raw => JSON.parse(raw, (_, value) => typeof value === 'string' ? formulas(value) : value)).catch(() => fallback);

export async function write(file, data) {
  await writeFile(`${file}.new`, data, { mode: 0o600 });
  await rename(`${file}.new`, file);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
  hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', lrm: '', rlm: '' };

export const decode = value => value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
  const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

// xSiTe's equation editor leaves {"version":"1.1","math":"<math ...>...</math>"} in the text of a post.
const FORMULA = /\{\s*"version"\s*:\s*"[^"{}]*"\s*,\s*"math"\s*:\s*"\s*((?:<|\\u003c)math\b[\s\S]*?\/math(?:>|\\u003e)|[^"\\]*(?:\\[\s\S][^"\\]*)*)(?:\\[nrt]|\s)*"[^{}]*\}/gi;

// What a formula says: its alttext, or else the symbols in order.
function readable(source) {
  const math = source.replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/\\[nrt]/g, ' ').replace(/\\(.)/g, '$1');
  const said = /<math\b[^>]*?\balttext\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(math);
  return (said?.[1] ?? said?.[2] ?? math.replace(/<annotation(-xml)?\b[\s\S]*?<\/annotation\1>/gi, '')
    .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim() || '[formula]';
}

// `finish` gets the words with their entities still in them.
export const formulas = (value, finish = decode) => value.includes('math') ?
  value.replace(FORMULA, (_, source) => finish(readable(source))) : value;
// Inside HTML that still has to be turned into text, where a bare < would be taken for a tag.
const beforeTags = html => formulas(html, words => words.replaceAll('<', '&lt;'));

export const fromHtml = html => decode(html
  .replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
  .replace(/<a\b[^>]*?href="(https?:[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
  .replace(/<img\b[^>]*>/gi, '[image]')
  .replace(/\s+/g, ' ')
  .replace(/<li\b[^>]*>/gi, '\n- ')
  .replace(/<br\b[^>]*>|<\/(p|div|h[1-6]|tr|ul|ol|blockquote|pre)>/gi, '\n')
  .replace(/<\/?[a-z][^>]*>/gi, ''))
  .replace(/[ \t ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// xSiTe's rich text: some places fill in Text, forum posts only Html.
// Text leaves out where a link goes.
export const plain = rich => {
  const text = formulas(rich?.Text ?? '').trim();
  // Formulas are replaced again afterwards, for one that was written with entities.
  return (!/<a\b[^>]*href="https?:/i.test(rich?.Html ?? '') && text) ||
    formulas(fromHtml(beforeTags(rich?.Html ?? ''))) || text;
};
