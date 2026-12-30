// RBS names rooms building-level-unit-room: "E6-04-05-DR303" is room DR303 on level 4 of E6.
export function level({ room }) {
  const parts = room.split('-');
  return parts.length < 4 ? undefined : parts[1].replace(/^0+(?=.)/, '');
}

// Building and level of a room code, a court name, or just "E2". Levels that are not numbers are unknown.
export function place(code) {
  const [, building, floor] = code.toUpperCase().match(/^([^-]*)(?:-(\d+)(?=-|$))?/);
  return { building, level: floor === undefined ? undefined : Number(floor) };
}

// "L4 DR303" within a building's picture and buttons, unless two rooms would then look alike.
export function shortNames(rooms) {
  const short = room => {
    // Courts and tables are a unit number and then a name: "E5-04-002 Badminton Court 10".
    const named = room.room.match(/^[A-Z0-9]+(?:-[A-Z0-9]+)+ (.+)$/i);
    if (named) return named[1];
    return level(room) ? `L${level(room)} ${room.room.split('-').at(-1)}` : room.room;
  };
  return rooms.map(room => rooms.filter(other => short(other) === short(room)).length > 1 ? room.room : short(room));
}
