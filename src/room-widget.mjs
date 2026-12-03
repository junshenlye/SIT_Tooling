import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { fetchAvailability } from './availability.mjs';

export const pickerUri = 'ui://sit-tooling/room-picker-v1.html';
export const pickerMime = 'text/html;profile=mcp-app';
const output = fileURLToPath(new URL('../room-pickers/', import.meta.url));

function widgetData(snapshot) {
  return {
    date: snapshot.date, start: snapshot.start_time, end: snapshot.end_time,
    checkedAt: snapshot.checked_at, status: snapshot.status, truncated: snapshot.truncated_partitions,
    unchecked: snapshot.missing_locations.map(entry => entry.location),
    rooms: snapshot.rooms.map(({ room, location, capacity, windows }) => ({ room, location, capacity, windows })),
  };
}

export async function widgetTemplate(data = null) {
  const template = await readFile(new URL('./room-widget.html', import.meta.url), 'utf8');
  const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const list = data ? `<p>${escape(data.date)} · ${escape(data.start)}–${escape(data.end)} SGT · ${escape(data.status)} coverage</p><ul>` +
    data.rooms.map(room => `<li>${escape(room.room)} · ${room.windows.map(w => escape(w.start) + '–' + escape(w.end)).join(', ')}</li>`).join('') +
    '</ul>' : '';
  return template.replace('<!-- SNAPSHOT -->', () => JSON.stringify(data).replaceAll('<', '\\u003c'))
    .replace('<!-- AVAILABLE WINDOWS -->', () => list);
}

export function renderRoomWidget(snapshot) {
  return widgetTemplate(widgetData(snapshot));
}

export async function writeRoomPicker(data, directory = output) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const folder = await mkdtemp(join(directory, data.date + '-'));
  const path = join(folder, 'SIT-Room-Picker.html');
  await writeFile(path, await widgetTemplate(data), { mode: 0o600 });
  return { status: data.status, path, date: data.date, start_time: data.start,
    end_time: data.end, checked_at: data.checkedAt, rooms_with_free_time: data.rooms.length };
}

export function pickerResponse(summary, data) {
  const count = data.rooms.length;
  const lines = [`${data.date} · ${data.start}–${data.end} SGT · ${count} ${count === 1 ? 'room has' : 'rooms have'} verified free time.`];
  if (data.status !== 'complete') lines.push('Coverage is incomplete.');
  // A text-only client can show actual options even if it cannot open a local file.
  if (count) {
    const escape = text => String(text).replace(/[|\\\r\n]/g, ' ');
    lines.push(['| Room | Seats | Verified free (SGT) |', '| --- | ---: | --- |',
      ...data.rooms.slice(0, 5).map(room => `| ${escape(room.room)} | ${room.capacity ?? '—'} | ${room.windows.map(w => w.start + '–' + w.end).join(', ')} |`)].join('\n'));
    if (count > 5) lines.push(`Showing 5 of ${count} rooms. The picker includes every verified window.`);
  }
  lines.push(`[Open SIT Room Picker](<sandbox:${summary.path}>)`);
  return { structuredContent: summary, content: [{ type: 'text', text: lines.join('\n\n') }], _meta: { roomPicker: data } };
}

export async function createRoomWidget(params, { mcp = false } = {}) {
  const snapshot = await fetchAvailability({ ...params, duration_minutes: 30 }, { includeWindows: true, limit: Infinity });
  const data = widgetData(snapshot);
  const summary = await writeRoomPicker(data);
  return mcp ? pickerResponse(summary, data) : summary;
}
