import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchAvailability } from './availability.mjs';

export async function renderRoomWidget(snapshot) {
  const template = await readFile(new URL('./room-widget.html', import.meta.url), 'utf8');
  const data = {
    date: snapshot.date, start: snapshot.start_time, end: snapshot.end_time,
    checkedAt: snapshot.checked_at, status: snapshot.status, truncated: snapshot.truncated_partitions,
    unchecked: snapshot.missing_locations.map(entry => entry.location),
    rooms: snapshot.rooms.map(({ room, location, capacity, windows }) => ({ room, location, capacity, windows })),
  };
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  return template.replace('<!-- SNAPSHOT -->', () => json);
}

export async function createRoomWidget(params) {
  const snapshot = await fetchAvailability({ ...params, duration_minutes: 30 }, { includeWindows: true, limit: Infinity });
  const directory = await mkdtemp(join(tmpdir(), 'sit-rooms-'));
  const path = join(directory, 'SIT-Room-Picker.html');
  await writeFile(path, await renderRoomWidget(snapshot), { mode: 0o600 });
  return { status: snapshot.status, path, date: snapshot.date, start_time: snapshot.start_time,
    end_time: snapshot.end_time, checked_at: snapshot.checked_at, rooms_with_free_time: snapshot.total_matches };
}
