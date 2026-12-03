export function minutes(time) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function clock(value) {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

export function earliestRoomWindow(slots, { start_time, end_time, duration_minutes }) {
  const start = minutes(start_time);
  const end = minutes(end_time);
  const intervals = slots.map(slot => ({
    start: Math.max(start, minutes(slot.start)), end: Math.min(end, minutes(slot.end)),
    available: slot.available,
  })).filter(slot => slot.start < slot.end);
  const boundaries = [...new Set([start, end, ...intervals.flatMap(slot => [slot.start, slot.end])])].sort((a, b) => a - b);
  let windowStart = start;

  for (let index = 1; index < boundaries.length; index++) {
    const left = boundaries[index - 1];
    const right = boundaries[index];
    const covering = intervals.filter(slot => slot.start <= left && slot.end >= right);
    if (!covering.length || covering.some(slot => slot.available !== true)) {
      windowStart = right;
    } else if (right - windowStart >= duration_minutes) {
      return { start: clock(windowStart), end: clock(windowStart + duration_minutes) };
    }
  }
  return null;
}
