// Which trimester a module belongs to, worked out from when it starts.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { XsiteError } from './config.js';

const DAY = 86_400_000;
export const NO_TERM = 'no-term';

// SIT's year starts in September: T1 Sep-Dec, T2 Jan-Apr, T3 May-Aug. A module opening a little early
// belongs to the trimester about to start.
export function termOf(start) {
  const at = Date.parse(start ?? '') || (typeof start === 'number' ? start : NaN);
  if (!Number.isFinite(at)) return NO_TERM;
  const date = new Date(at + 21 * DAY + 8 * 3_600_000);
  const month = date.getUTCMonth() + 1;
  const year = date.getUTCFullYear();
  return month >= 9 ? `AY${year}-T1` : `AY${year - 1}-T${month <= 4 ? 2 : 3}`;
}

// Corrections you write by hand: { "<module id or code>": "AY2026-T1" }.
export const corrections = root => readFile(join(root, 'terms.json'), 'utf8').then(JSON.parse, () => ({}));
export const termFor = (module, fixed = {}) => fixed[module.id] ?? fixed[module.code] ?? termOf(module.start);

const running = (module, now) => !(Date.parse(module.end) < now) && !(Date.parse(module.start) > now);

// The modules a request is about. `term` is "current" (the default), "previous", "all" or a label.
export function inTerm(modules, term, now = Date.now()) {
  const wanted = String(term || 'current').trim().toUpperCase();
  if (wanted === 'ALL') return modules;
  const labels = [...new Set(modules.map(module => module.term))].filter(label => label !== NO_TERM).sort();
  const today = termOf(now - 21 * DAY);
  if (wanted === 'CURRENT') {
    const found = modules.filter(module => module.term === today || running(module, now));
    // Between trimesters nothing is running: show the newest one instead of nothing.
    return found.some(module => module.term !== NO_TERM) ? found :
      modules.filter(module => module.term === labels.at(-1) || running(module, now));
  }
  const label = wanted === 'PREVIOUS' ? labels.filter(label => label < today).at(-1) :
    labels.find(label => label.toUpperCase() === wanted);
  if (!label) {
    throw new XsiteError('NO_SUCH_TERM',
      `No modules for that trimester. Use one of: current, previous, all, ${labels.join(', ')}`);
  }
  return modules.filter(module => module.term === label);
}
