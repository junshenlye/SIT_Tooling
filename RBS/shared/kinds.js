// What can be booked. Discussion rooms are the original and the default; the rest were read from RBS
// on 16 Dec 2026 as the facilities a student account may book. `npm run probe` shows them again.
import { RbsError } from './config.js';

const SPORTS = 'Sports & Recreational';
const PLAY = ['Recreation', 'Training'];
const STUDY = ['Study discussion', 'Project meeting'];

// `code` marks the kind on a Telegram button. `notice` kinds are asked of RBS for their first bookable day.
const kind = (code, emoji, label, noun, resourceType, search, purposes, more) =>
  ({ code, emoji, label, noun, resourceType, search, purposes, days: 21, gapRule: false, notice: false, ...more });

export const KINDS = {
  room: kind('', '📚', 'Discussion room', 'rooms', 'Discussion Room', '', STUDY, { days: 7, gapRule: true }),
  library: kind('l', '📖', 'Library room', 'rooms', 'Library Facilities', '', STUDY, { days: 14 }),
  badminton: kind('b', '🏸', 'Badminton', 'courts', SPORTS, 'Badminton Court', PLAY, { notice: true, group: 'sports' }),
  pool: kind('p', '🎱', 'Pool table', 'tables', SPORTS, 'Cue Zone Pool', PLAY, { notice: true, group: 'sports' }),
  tennis: kind('t', '🎾', 'Tennis', 'courts', SPORTS, 'Tennis', PLAY, { notice: true, group: 'sports' }),
  multipurpose: kind('m', '🏀', 'Multi-purpose court or hall', 'spaces', SPORTS, 'Multi-Purpose', PLAY, { notice: true, group: 'sports' }),
  darts: kind('d', '🎯', 'Darts room', 'rooms', SPORTS, 'Darts', PLAY, { notice: true, group: 'sports' }),
  dance: kind('a', '💃', 'Dance studio', 'studios', 'Performing Arts Studios', '', PLAY, { notice: true }),
  ict: kind('i', '💻', 'ICT lab', 'labs', 'ICT Laboratory', '', STUDY, { notice: true, group: 'labs' }),
  bcd: kind('c', '🏗️', 'BCD lab', 'labs', 'BCD Laboratory', '', STUDY, { notice: true, group: 'labs' }),
  hss: kind('h', '🩺', 'HSS lab', 'labs', 'HSS Laboratory', '', STUDY, { notice: true, group: 'labs' }),
};

export const GROUPS = {
  sports: { emoji: '🏅', label: 'Sports & recreation' },
  labs: { emoji: '🧪', label: 'Labs' },
};

export function kindOf(name = 'room') {
  if (typeof name !== 'string' || !Object.hasOwn(KINDS, name)) {
    throw new RbsError('INVALID_KIND', `Choose one of: ${Object.keys(KINDS).join(', ')}.`);
  }
  return KINDS[name];
}

// Discussion rooms leave `kind` out, so their requests look exactly as they always have.
export const withKind = name => (kindOf(name ?? undefined) === KINDS.room ? {} : { kind: name });
