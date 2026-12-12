// The booking habit RBS users are held to: never strand a single free half hour. RBS's own rule check was
// seen to accept such choices (5 Dec 2026), so it is enforced here, before anything is booked.
// `cells` are consecutive half hours ('free', 'taken' or anything else); `chosen` marks the wanted ones.
// The start and end of the day, and closed half hours, do not count as the far side of a gap.
export function leavesLoneGap(cells, chosen) {
  const used = i => chosen[i] || cells[i] === 'taken';
  return cells.some((cell, i) => cell === 'free' && !chosen[i] && (chosen[i - 1] || chosen[i + 1]) &&
    used(i - 1) && used(i + 1));
}
