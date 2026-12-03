const markdownCell = value => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replace(/[\\`*_\[\]|]/g, '\\$&').replace(/[\r\n]/g, ' ');

export function visualizeRooms({ result }) {
  const candidates = result.status === 'candidates_only';
  const label = candidates ? 'Room candidates' : 'Verified free rooms';
  const rooms = candidates ? result.candidates : result.rooms;
  const byLocation = new Map((candidates ? [] : result.checked_locations).map(location => [location, 0]));
  const seen = new Set();
  const details = [];

  for (const room of rooms) {
    const location = candidates ? room.building : room.location;
    const key = JSON.stringify([room.room, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    byLocation.set(location, (byLocation.get(location) || 0) + 1);
    details.push({ room: room.room, location, ...(candidates ? { capacity: room.capacity } : {}) });
  }

  const counts = [...byLocation].sort(([left], [right]) => left.localeCompare(right))
    .map(([location, count]) => ({ location, count }));
  const from = candidates ? result.from : result.start_time;
  const to = candidates ? result.to : result.end_time;
  const missing = candidates ? [] : result.missing_locations.map(entry => entry.location);
  const coverage = [];
  if (candidates) {
    coverage.push('These rooms appeared in RBS search. Availability for the full window is unverified.');
    if (result.result_cap_reached) coverage.push('RBS reached its result cap, so additional rooms may be missing.');
  } else {
    if (result.status === 'unverified') coverage.push('No locations were verified for this window.');
    if (missing.length) coverage.push(`Unchecked locations — ${missing.map(markdownCell).join(', ')}.`);
    if (result.truncated_partitions) coverage.push('RBS truncated part of the search, so coverage is incomplete.');
    if (result.total_matches > rooms.length) coverage.push(`Showing ${rooms.length} of ${result.total_matches} matching rooms.`);
  }

  const chart = counts.length > 1 && counts.some(row => row.count > 0) &&
    counts.length <= 12 && counts.every(row => /^[A-Za-z0-9 ._-]{1,32}$/.test(row.location))
    ? ['```mermaid', 'xychart-beta', `    x-axis [${counts.map(row => `"${row.location}"`).join(', ')}]`,
      `    y-axis "${label}" 0 --> ${Math.max(...counts.map(row => row.count))}`,
      `    bar [${counts.map(row => row.count).join(', ')}]`, '```'].join('\n')
    : '';
  const table = counts.length ? ['| Location | Count |', '| --- | ---: |',
    ...counts.map(row => `| ${markdownCell(row.location)} | ${row.count} |`)].join('\n') : '';
  const roomList = details.length ? ['| Room | Location |' + (candidates ? ' Capacity |' : ''),
    '| --- | --- |' + (candidates ? ' ---: |' : ''), ...details.map(row =>
      `| ${markdownCell(row.room)} | ${markdownCell(row.location)} |${candidates ? ` ${row.capacity ?? 'Unknown'} |` : ''}`)].join('\n') : '';
  const heading = `### ${label} · ${result.date}, ${from}–${to} SGT`;
  const markdown = [heading, ...coverage, chart, table, roomList,
    `Checked at ${result.checked_at}.`].filter(Boolean).join('\n\n');
  return { status: result.status, date: result.date, from, to, timezone: 'Asia/Singapore',
    checked_at: result.checked_at, missing_locations: missing, counts, rooms: details, markdown };
}
