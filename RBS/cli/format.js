export function format(command, result) {
  if (command === 'find') {
    const lines = [`${result.date}  ${result.from}-${result.to} SGT  (${result.duration} min or longer)`];
    if (result.status === 'unverified') lines.push('Nothing could be checked. This does NOT mean every room is taken.');
    else if (!result.rooms_checked) lines.push('No discussion room you can book matches that request.');
    else if (!result.rooms.length) lines.push(`No free room among the ${result.rooms_checked} checked.`);
    for (const room of result.rooms) {
      lines.push(`${room.room.padEnd(20)} ${String(room.capacity ?? '?').padStart(3)} seats  ` +
        room.free.map(window => `${window.from}-${window.to}`).join(', '));
    }
    if (result.status === 'partial') {
      lines.push(`Incomplete: ${result.unchecked.length} room(s) not fully checked` +
        `${result.truncated ? ', and RBS cut off the search' : ''}.`);
    }
    return lines.join('\n');
  }
  if (command === 'room') {
    return [`${result.room}  ${result.date} (SGT)`,
      ...result.slots.map(slot => `${slot.from}-${slot.to}  ${slot.status}`)].join('\n');
  }
  if (command === 'bookings') {
    if (!result.bookings.length) return `No ${result.filter} bookings.`;
    const lines = result.bookings.map(b => [b.date, b.time, b.room, b.status, b.bookingId].join('  '));
    return lines.join('\n');
  }
  if (command === 'plan') {
    return [...result.results.map(item => item.error ?
      `${item.request.date} ${item.request.from}-${item.request.to}: ${item.error}` : format('find', item) +
        (item.rooms_left_out ? `\n${item.rooms_left_out} more free room(s). Name a building to see them.` : '')),
    'Nothing was booked.'].join('\n\n');
  }
  return [result.status, result.note].filter(Boolean).join(': ');
}
