import { RbsError } from './config.js';

export const TIMEZONE = 'Asia/Singapore';

export function minutes(time) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

export function clock(total) {
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function today(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

// RBS expects dates such as "4 Dec 2026".
export function portalDate(date) {
  const [year, month, day] = date.split('-').map(Number);
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${day} ${names[month - 1]} ${year}`;
}

export function validateWindow({ date, from, to }, now = new Date()) {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || Number.isNaN(+parsed) || parsed.toISOString().slice(0, 10) !== date) {
    throw new RbsError('INVALID_DATE', 'Use a real date in YYYY-MM-DD format.');
  }
  if (date < today(now)) throw new RbsError('INVALID_DATE', 'That date has already passed in Singapore.');
  const time = /^(?:[01]\d|2[0-3]):(?:00|30)$/;
  if (!time.test(from ?? '') || !time.test(to ?? '') || from >= to) {
    throw new RbsError('INVALID_TIME', 'Use increasing HH:MM times on the hour or half hour, such as 14:00 16:30.');
  }
  const nowTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now);
  // The half hour now in progress is still allowed; earlier ones are not.
  if (date === today(now) && minutes(from) < Math.floor(minutes(nowTime) / 30) * 30) {
    throw new RbsError('INVALID_TIME', 'That start time has already passed today in Singapore.');
  }
  return { date, from, to };
}

// "14:00" at 14:05 Singapore time.
export function currentHalfHour(now = new Date()) {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now);
  return clock(Math.floor(minutes(time) / 30) * 30);
}
