// What can be booked, and how each differs. Discussion rooms are the original and the default.
import { RbsError } from './config.js';

const env = process.env;

// The recreation resource types and search words have not been read from real RBS yet.
// `npm run probe` shows what RBS calls them; set the variables if the defaults find nothing.
export const KINDS = {
  room: { code: '', label: 'Discussion room', emoji: '📚', noun: 'rooms', resourceType: 'Discussion Room', search: '',
    days: 7, gapRule: true, purposes: ['Study discussion', 'Project meeting'] },
  badminton: { code: 'b', label: 'Badminton', emoji: '🏸', noun: 'courts',
    resourceType: env.RBS_BADMINTON_TYPE ?? '', search: env.RBS_BADMINTON_SEARCH ?? 'Badminton',
    days: 21, gapRule: false, purposes: ['Recreation', 'Training'] },
  pool: { code: 'p', label: 'Pool table', emoji: '🎱', noun: 'tables',
    resourceType: env.RBS_POOL_TYPE ?? '', search: env.RBS_POOL_SEARCH ?? 'Pool',
    days: 21, gapRule: false, purposes: ['Recreation', 'Social'] },
};

export function kindOf(name = 'room') {
  if (typeof name !== 'string' || !Object.hasOwn(KINDS, name)) {
    throw new RbsError('INVALID_KIND', `Choose one of: ${Object.keys(KINDS).join(', ')}.`);
  }
  return KINDS[name];
}

// Discussion rooms leave `kind` out, so their requests look exactly as they always have.
export const withKind = name => (kindOf(name ?? undefined) === KINDS.room ? {} : { kind: name });
