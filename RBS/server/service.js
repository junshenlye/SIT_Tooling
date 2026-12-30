import { actions } from '../core/actions.js';
import { RbsError } from '../shared/config.js';
import { createQueue } from './queue.js';

const PLAN_LIMIT = 10;
const ANYWHERE_ROOMS = 20; // Rooms listed per search when no building narrows it down.
const STOP = new Set(['LOGIN_BLOCKED', 'NOT_CONFIGURED', 'BROWSER_FAILED', 'PORTAL_UNAVAILABLE', 'BUSY']);

export function createService({ session, queue = createQueue(), cacheMs = 30_000, deadlineMs = 150_000,
  graceMs = 15_000, onWedged = () => {}, now = Date.now }) {
  const cache = new Map();

  // The lock is released only after the job has really stopped, even when it overran.
  // A job that survives the browser being closed is wedged: onWedged restarts the process,
  // because starting the next job beside it would put two requests on RBS.
  const locked = job => queue.run(async () => {
    let expired = false;
    let giveUp;
    let kill;
    const wedged = new Promise((_, reject) => { giveUp = reject; });
    const timer = setTimeout(() => {
      expired = true;
      void session.close();
      kill = setTimeout(() => {
        onWedged();
        giveUp(new RbsError('TIMEOUT', 'RBS took too long. The server is restarting.'));
      }, graceMs);
    }, deadlineMs);
    try {
      return await Promise.race([job(), wedged]);
    } catch (error) {
      throw expired ? new RbsError('TIMEOUT', 'RBS took too long. Try again.') : error;
    } finally {
      clearTimeout(timer);
      clearTimeout(kill);
    }
  });

  // Identical searches in flight or just finished share one RBS visit.
  function cached(name, input) {
    const { query, task } = actions[name](input);
    const key = JSON.stringify([name, query]);
    for (const [other, entry] of cache) if (entry.expires <= now()) cache.delete(other);
    if (cache.has(key)) return cache.get(key).result;
    const entry = { expires: Infinity };
    entry.result = locked(() => session.run(task, { reuse: true })).then(result => {
      entry.expires = result.status === 'unverified' ? 0 : now() + cacheMs;
      return result;
    }, error => {
      cache.delete(key);
      throw error;
    });
    cache.set(key, entry);
    return entry.result;
  }

  const find = input => cached('find', input);

  return {
    find,
    schedule: input => cached('schedule', input),
    overview: input => cached('overview', input),
    earliest: input => cached('earliest', input),
    // Never cached: it answers about this moment.
    async check(input) {
      const { task } = actions.check(input);
      return locked(() => session.run(task));
    },
    // Never cached or shared: each call is one deliberate booking.
    async book(input) {
      const { task } = actions.book(input);
      try {
        return await locked(() => session.run(task));
      } finally {
        cache.clear();
      }
    },
    async cancel(input) {
      const { task } = actions.cancel(input);
      try {
        return await locked(() => session.run(task));
      } finally {
        cache.clear();
      }
    },
    // Never cached. It sends a request like the searches, so it may reuse a page loaded just before.
    async bookings(input) {
      const { task } = actions.bookings(input);
      return locked(() => session.run(task, { reuse: true }));
    },
    // signed_in_at older than the request means saved cookies were reused.
    login: () => locked(() => session.run(async () => {
      const at = session.signedInAt?.();
      return { status: 'signed_in', ...(at && { signed_in_at: new Date(at).toISOString() }) };
    })),
    async status() {
      try {
        return await locked(() => session.run(async () => ({ status: 'signed_in' }), { allowLogin: false }));
      } catch (error) {
        if (error.code !== 'LOGIN_REQUIRED') throw error;
        return { status: 'signed_out' };
      }
    },
    async logout() {
      await locked(() => session.signOut());
      cache.clear();
      return { status: 'signed_out', note: 'Saved cookies were deleted. The .env file was not touched.' };
    },
    // Several searches in one call. Each takes the lock separately, so a quick request can slip between.
    async plan({ items } = {}) {
      if (!Array.isArray(items) || !items.length || items.length > PLAN_LIMIT) {
        throw new RbsError('INVALID_PLAN', `Give 1 to ${PLAN_LIMIT} searches.`);
      }
      items.forEach(item => actions.find(item ?? {})); // Reject the whole plan before touching RBS.
      const results = [];
      let stopped;
      for (const item of items) {
        if (stopped) {
          results.push({ request: item, error: 'SKIPPED' });
          continue;
        }
        try {
          const found = await find(item);
          // Named buildings are listed in full: a room missing here would be taken to be unavailable.
          const rooms = item.buildings?.length ? found.rooms : found.rooms.slice(0, ANYWHERE_ROOMS);
          const left = found.rooms.length - rooms.length;
          results.push({ request: item, ...found, rooms, total_rooms: found.rooms.length,
            ...(left && { rooms_left_out: left }) });
        } catch (error) {
          if (!(error instanceof RbsError)) throw error;
          results.push({ request: item, error: error.code, message: error.message });
          if (STOP.has(error.code)) stopped = true;
        }
      }
      return { results, booked: false };
    },
    health: () => ({ status: 'ok', waiting: queue.size }),
  };
}
