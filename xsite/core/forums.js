// One module's forums: read all of it, and show one thread.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { XsiteError } from './config.js';
import { line, plain, quote, when, write } from './text.js';

const PAGE = 100;
const MAX_PAGES = 100;

const gone = status => status === 403 || status === 404;

async function readPosts(get, path, me) {
  const found = new Map();
  for (let number = 1; number <= MAX_PAGES; number += 1) {
    const { status, body } = await get(`${path}?pageSize=${PAGE}&pageNumber=${number}`);
    if (gone(status)) return { state: 'unavailable', posts: [] };
    if (status !== 200 || !Array.isArray(body)) return { state: 'failed', posts: [] };
    const before = found.size;
    for (const post of body) found.set(post.PostId, post);
    if (body.length < PAGE || found.size === before) {
      return {
        state: 'ok',
        posts: [...found.values()].filter(post => !post.IsDeleted).map(post => ({
          id: post.PostId, thread: post.ThreadId, parent: post.ParentPostId ?? null, subject: post.Subject ?? '',
          author: post.IsAnonymous ? 'Anonymous' : post.PostingUserDisplayName ?? 'Unknown',
          posted: post.DatePosted, text: plain(post.Message),
          mine: me !== undefined && String(post.PostingUserId) === String(me),
        })),
      };
    }
  }
  return { state: 'failed', posts: [] };
}

export async function readForums(get, root, moduleId, progress = () => {}, me) {
  const base = `${root}/${moduleId}/discussions/forums/`;
  const forums = await get(base);
  if (gone(forums.status)) return { state: 'unavailable', topics: [] };
  if (forums.status !== 200 || !Array.isArray(forums.body)) return { state: 'failed', topics: [] };
  const topics = [];
  for (const forum of forums.body.filter(forum => !forum.IsHidden)) {
    const path = `${base}${forum.ForumId}/topics/`;
    const listed = await get(path);
    if (!gone(listed.status) && (listed.status !== 200 || !Array.isArray(listed.body))) {
      return { state: 'failed', topics: [] };
    }
    for (const topic of (Array.isArray(listed.body) ? listed.body : []).filter(topic => !topic.IsHidden)) {
      progress(topics.length);
      topics.push({
        id: topic.TopicId, forumId: forum.ForumId, forum: forum.Name, title: topic.Name,
        mustPost: Boolean(topic.MustPostToParticipate || forum.MustPostToParticipate),
        ...await readPosts(get, `${path}${topic.TopicId}/posts/`, me),
      });
    }
  }
  return { state: 'ok', topics };
}

// Keeps the old posts of a topic that could not be read this time.
export function carry(current, previous) {
  const old = new Map((previous?.topics ?? []).map(topic => [topic.id, topic]));
  for (const topic of current.topics) {
    const before = old.get(topic.id);
    if (topic.state === 'failed' && ['ok', 'stale'].includes(before?.state)) {
      Object.assign(topic, { state: 'stale', posts: before.posts });
    }
  }
  return current;
}

export function threads(topic) {
  const grouped = new Map();
  for (const post of topic.posts) {
    if (!grouped.has(post.thread)) grouped.set(post.thread, []);
    grouped.get(post.thread).push(post);
  }
  return [...grouped].map(([id, posts]) => {
    posts.sort((a, b) => Date.parse(a.posted) - Date.parse(b.posted));
    const first = posts.find(post => post.parent === null) ?? posts[0];
    return { id, posts, first, latest: posts.at(-1).posted, mine: posts.some(post => post.mine) };
  });
}

function renderThread(thread) {
  const children = new Map();
  const ids = new Set(thread.posts.map(post => post.id));
  for (const post of thread.posts) {
    const parent = ids.has(post.parent) ? post.parent : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(post);
  }
  const out = [];
  const walk = (parent, depth) => {
    for (const post of children.get(parent) ?? []) {
      const margin = '> '.repeat(Math.min(depth, 5));
      out.push(`${margin}**${line(post.author)}**${post.mine ? ' (you)' : ''}, ${when(post.posted)}` +
        ` [post ${post.id}]\n` +
        `${margin}\n${quote(post.text).split('\n').map(part => margin + part).join('\n')}\n`);
      walk(post.id, depth + 1);
    }
  };
  walk(null, 0);
  return `### [${thread.id}] ${line(thread.first.subject) || '(no subject)'}\n\n${out.join('\n')}`;
}

export function thread(data, id) {
  for (const topic of data.topics) {
    const found = threads(topic).find(thread => thread.id === Number(id));
    if (found) return `${line(topic.forum)} / ${line(topic.title)}\n\n${renderThread(found)}`;
  }
  throw new XsiteError('NO_SUCH_THREAD', `No thread ${id} in the last sync of this module.`);
}

export const loadForums = folder => readFile(join(folder, 'forums.json'), 'utf8').then(JSON.parse, () => null);

export async function writeForums(folder, found, now = Date.now()) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const previous = await loadForums(folder);
  if (found.state === 'failed' && previous) {
    throw new XsiteError('UNEXPECTED_RESPONSE', 'The forums could not be read. The previous reading is kept.');
  }
  const data = { taken: now, ...carry(found, previous) };
  await write(join(folder, 'forums.json'), JSON.stringify(data));
  return data;
}
