import { TaskError } from './config.mjs';
import { withRbsSession } from './session.mjs';
import fetcher from './fetcher/fetcher.cjs';
import model from './fetcher/model.cjs';

const { RbsFetcher } = fetcher;
const { validateQuery, minutes, clock } = model;
const workers = new WeakMap();

export function availabilityQuery(params) {
  if (params.room && params.buildings?.length) {
    throw new TaskError('INVALID_SCOPE', 'Choose one room or a list of buildings.');
  }
  try {
    const { date, start_time: from, end_time: to, room, buildings } = params;
    if (!from || !to) throw new TaskError('INVALID_RANGE', 'Supply start_time and end_time.');
    const query = validateQuery({ date, from, to,
      durationMinutes: params.duration_minutes ?? (minutes(to) - minutes(from)),
      minCapacity: params.min_capacity,
      scope: room ? { kind: 'room', room: room.trim() } : buildings?.length ?
        { kind: 'area', buildings: buildings.map(building => building.trim()) } : { kind: 'campus' },
    });
    if (query.durationMinutes > minutes(query.to) - minutes(query.from)) {
      throw new TaskError('INVALID_DURATION', 'The duration must fit in the requested time window.');
    }
    return query;
  } catch (error) {
    if (!error.code) throw error;
    throw new TaskError(error.code, error.message);
  }
}

export function summarizeAvailability(snapshot, { includeSlots = false, includeWindows = false, limit = 10 } = {}) {
  const { query, coverage } = snapshot;
  const rooms = snapshot.rooms.filter(room => room.readStatus === 'ok' && room.availableWindows.length)
    .map(room => ({ room: room.name, location: room.building, capacity: room.capacity,
      start: room.availableWindows[0].start,
      end: clock(minutes(room.availableWindows[0].start) + query.durationMinutes),
      ...(includeWindows ? { windows: room.availableWindows.map(({ start, end }) => ({ start, end })) } : {}),
    })).sort((a, b) => a.start.localeCompare(b.start) || a.room.localeCompare(b.room));
  const missingLocations = new Set(snapshot.rooms.filter(room => room.readStatus === 'unreadable' ||
    room.slots.some(slot => slot.status === 'unknown')).map(room => room.building));
  const checkedLocations = new Set(snapshot.rooms.filter(room => room.readStatus === 'ok' &&
    !missingLocations.has(room.building)).map(room => room.building));
  const status = coverage.complete ? 'complete' : snapshot.summary.schedulesRead ? 'partial' : 'unverified';
  const result = { status, date: query.date, start_time: query.from, end_time: query.to,
    timezone: snapshot.timezone, checked_at: snapshot.finishedAt,
    rooms: rooms.slice(0, limit), total_matches: rooms.length,
    checked_locations: [...checkedLocations],
    missing_locations: [...missingLocations].map(location => ({ location, status: 'SLOTS_UNVERIFIED' })),
    rooms_discovered: snapshot.summary.rooms, schedules_read: snapshot.summary.schedulesRead,
    truncated_partitions: coverage.truncatedPartitions.length, runtime_ms: snapshot.timing.wallMilliseconds };
  if (includeSlots) {
    const room = snapshot.rooms[0];
    result.schedule = room ? { room: room.name, location: room.building, capacity: room.capacity,
      status: room.readStatus, slots: room.slots.map(({ start, end, status }) => ({ start, end, status })) } : null;
  }
  return result;
}

export function fetchAvailability(params, options) {
  const query = availabilityQuery(params);
  return withRbsSession(async page => {
    let worker = workers.get(page);
    if (!worker) {
      worker = new RbsFetcher(page);
      workers.set(page, worker);
    }
    try {
      return summarizeAvailability(await worker.snapshot(query), options);
    } catch (error) {
      if (error.code === 'REAUTH_REQUIRED') throw new TaskError('LOGIN_REQUIRED', 'Reconnect to SIT before retrying.');
      if (typeof error.code === 'string') throw new TaskError(error.code, error.message);
      throw error;
    }
  }, { bookingPage: true });
}
