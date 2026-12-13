import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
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
