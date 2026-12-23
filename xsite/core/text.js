// Shared by everything that writes readable files.
import { readFile, rename, writeFile } from 'node:fs/promises';

export const when = date => date ? new Date(date).toLocaleString('en-SG', {
  timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}) : 'no date';

export const line = value => String(value ?? '').replace(/\s+/g, ' ').trim();
export const quote = value => value.split('\n').map(part => `> ${part}`).join('\n');

// A missing or damaged file is `fallback`: the next refresh writes it again.
export const readJson = (file, fallback = null) => readFile(file, 'utf8').then(JSON.parse).catch(() => fallback);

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
export const plain = rich => (!/<a\b[^>]*href="https?:/i.test(rich?.Html ?? '') && (rich?.Text ?? '').trim()) ||
  fromHtml(rich?.Html ?? '') || (rich?.Text ?? '').trim();
