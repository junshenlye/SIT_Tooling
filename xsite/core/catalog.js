// What a downloaded file is, from its name: a category to find it under and a title short enough for a button.
import { extname } from 'node:path';
import { ORIGIN } from './config.js';

// Where a person opens something that is not a file here: a link, a video or an interactive lesson.
// Lessons are never opened by this tool, because xSiTe then marks them as viewed.
export const addressOf = (moduleId, item) => item.url ? new URL(item.url, ORIGIN).href :
  `${ORIGIN}/d2l/le/content/${moduleId}/viewContent/${item.id}/View`;

// The first that matches wins, so "Week 3 Lab" is a lab and "Assignment 1 lecture notes" an assignment.
const CATEGORIES = [
  ['Assignments', /assign|project|brief|requirement|rubric|assessment|coursework/],
  ['Labs', /\blab|practical/],
  ['Tutorials', /\btut|tutorial|worksheet|exercise|problem set/],
  ['Lectures', /\blec|lecture|\bweek|\bwk|\btopic|slides?\b|chapter|\.pptx?$/],
];
export const ORDER = ['Lectures', 'Tutorials', 'Labs', 'Assignments', 'Other'];

const spaced = name => name.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
  .replace(/\b(week|wk|lab|topic|lecture|lec|tutorial|tut)(\d)/gi, '$1 $2').replace(/\s+/g, ' ').trim();

export function describe(name) {
  const end = extname(name);
  const words = spaced(name.slice(0, name.length - end.length));
  const found = CATEGORIES.find(([, match]) => match.test(`${words.toLowerCase()}${end.toLowerCase()}`));
  // The module is already known where this is shown, so a leading module code only takes up room.
  const title = words.replace(/^[A-Z]{2,4} ?\d{4}[A-Z]?\s+/, '') || name;
  return { category: found?.[0] ?? 'Other', title: end ? `${title} · ${end.slice(1).toUpperCase()}` : title };
}
