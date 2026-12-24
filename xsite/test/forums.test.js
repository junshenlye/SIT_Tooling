import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { activity } from '../core/activity.js';
import { index, loadForums, readForums, thread, writeForums } from '../core/forums.js';
import { plain } from '../core/text.js';

let directory;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'sit-forums-')); });
after(() => rm(directory, { recursive: true, force: true }));

const post = (PostId, ThreadId, ParentPostId, more = {}) => ({
  PostId, ThreadId, ParentPostId, Subject: `Subject ${ThreadId}`, PostingUserDisplayName: 'Sam',
  DatePosted: new Date(Date.UTC(2026, 8, 1, 0, PostId)).toISOString(), IsRead: true,
  Message: { Text: `Body ${PostId}` }, ...more,
});

// Serves posts in pages, as xSiTe does. `posts` may be a number, for an error status.
function fake(posts, { forums = 200 } = {}) {
  return async path => {
    const url = new URL(path, 'https://example.test');
    if (url.pathname.endsWith('/forums/')) {
      return { status: forums, body: forums === 200 ? [{ ForumId: 1, Name: 'General' }] : null };
    }
    if (url.pathname.endsWith('/topics/')) return { status: 200, body: [{ TopicId: 2, Name: 'Questions' }] };
    if (typeof posts === 'number') return { status: posts, body: null };
    const size = Number(url.searchParams.get('pageSize'));
    const from = (Number(url.searchParams.get('pageNumber')) - 1) * size;
    return { status: 200, body: posts.slice(from, from + size) };
  };
}
const read = async (folder, posts) =>
  writeForums(folder, 'Networks', await readForums(fake(posts), '/root', 42), Date.UTC(2026, 11, 14));

const many = Array.from({ length: 205 }, (_, at) => post(at + 1, 1, at ? 1 : null));

test('reads every page of a long topic', async () => {
  const data = await read(join(directory, 'long'), many);
  assert.equal(data.topics[0].posts.length, 205);
  assert.match(index(data), /204 replies/);
});

test('marks what is new and unread, and nests replies', async () => {
  const folder = join(directory, 'new');
  const first = [post(1, 1, null), post(2, 2, null)];
  assert.doesNotMatch(index(await read(folder, first)), / new/);
  const data = await read(folder, [...first, post(3, 1, 1, { IsRead: false, IsAnonymous: true })]);
  const list = index(data);
  assert.match(list, /\[1\] Subject 1 \(Sam\), 1 replies.*1 new, 1 unread/);
  assert.ok(list.indexOf('[1]') < list.indexOf('[2]'), 'the thread with new posts comes first');
  assert.match(thread(data, 1), /Body 1[\s\S]*> \*\*Anonymous\*\*.*\(new, unread\)[\s\S]*> > Body 3/);
  assert.match(index(data, 1), /1 older threads are not listed/);
  assert.throws(() => thread(data, 99), { code: 'NO_SUCH_THREAD' });
  assert.match(await readFile(join(folder, 'forums.md'), 'utf8'), /Body 3/);
});

test('a topic that fails keeps its old posts and says so', async () => {
  const folder = join(directory, 'stale');
  await read(folder, [post(1, 1, null)]);
  const data = await read(folder, 500);
  assert.equal(data.topics[0].state, 'stale');
  assert.match(index(data), /previous reading[\s\S]*\[1\]/);
  assert.equal((await read(folder, [post(1, 1, null)])).topics[0].posts[0].new, false);
});

test('a failed forum list does not replace a good reading', async () => {
  const folder = join(directory, 'kept');
  await read(folder, [post(1, 1, null)]);
  const failed = await readForums(fake([], { forums: 500 }), '/root', 42);
  await assert.rejects(writeForums(folder, 'Networks', failed), { code: 'UNEXPECTED_RESPONSE' });
  assert.equal((await loadForums(folder)).topics.length, 1);
});

test('turns formatted posts into plain text when that is all there is', () => {
  assert.equal(plain({ Text: ' as is ', Html: '<p>ignored</p>' }), 'as is');
  assert.equal(plain({ Text: '', Html: '<style>p{}</style><p>Is 2 &lt; 3&#63;</p>\n<ul><li>yes</li></ul>' +
    '<p><a href="https://example.test/x">notes</a> <img src="y"></p><script>bad()</script>' }),
  'Is 2 < 3?\n\n- yes\nnotes (https://example.test/x) [image]');
});

test('from xSiTe to the answer: only recent replies to your own posts are yours', async () => {
  const root = join(directory, 'activity');
  const now = Date.UTC(2026, 11, 14);
  const at = days => new Date(now - days * 86_400_000).toISOString();
  const posts = [post(1, 1, null, { PostingUserId: 7, DatePosted: at(40) }),
    post(2, 1, 1, { PostingUserDisplayName: 'Recent', DatePosted: at(3) }),
    post(3, 1, 1, { PostingUserDisplayName: 'Old', DatePosted: at(30) }),
    post(4, 1, 2, { PostingUserDisplayName: 'Elsewhere', DatePosted: at(2) })];
  await writeForums(join(root, 'Networks_42'), 'Networks', await readForums(fake(posts), '/root', 42, undefined, '7'), now);
  const text = await activity(root, now);
  assert.match(text, /^# Forums, read .*Dec 2026/);
  assert.match(text, /Subject 1: Recent replied to you/);
  assert.doesNotMatch(text, /Old replied|Elsewhere replied/);
});

test('each topic lists its own threads only', () => {
  const topic = (id, title) => ({ id, forum: 'F', title, state: 'ok',
    posts: [{ id, thread: id, parent: null, subject: `About ${title}`, author: 'Sam', posted: '2026-12-01T00:00:00Z', text: 'x' }] });
  const text = index({ name: 'Networks', state: 'ok', taken: 0, topics: [topic(1, 'Labs'), topic(2, 'Exam')] });
  assert.equal(text.match(/About Labs/g).length, 1);
  assert.ok(text.indexOf('About Labs') < text.indexOf('## F / Exam'));
});
