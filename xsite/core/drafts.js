// Replies waiting for you. A model can add one; only you can send it.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DRAFTS_FILE, XsiteError } from './config.js';
import { loadForums, threads } from './forums.js';
import { line, write } from './text.js';

const MAX_WAITING = 20;
const MAX_TEXT = 8000;

export function createDrafts({ file = DRAFTS_FILE, now = Date.now } = {}) {
  const all = async () => {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new XsiteError('BAD_DRAFTS', 'The drafts file cannot be read.');
    }
  };
  const save = async drafts => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await write(file, JSON.stringify(drafts.slice(-200)));
  };
  // Changes are made one at a time, so two cannot overwrite each other.
  let queue = Promise.resolve();
  const change = task => {
    const result = queue.then(async () => {
      const drafts = await all();
      const answer = task(drafts);
      await save(drafts);
      return answer;
    });
    queue = result.catch(() => {});
    return result;
  };

  return {
    waiting: async () => (await all()).filter(draft => ['draft', 'unknown', 'sending'].includes(draft.state)),
    // `folder` is the module's snapshot folder, which holds the reading the draft answers.
    async add({ folder, thread, post, text }) {
      const data = await loadForums(folder);
      const found = data.topics.flatMap(topic => threads(topic).map(entry => ({ topic, ...entry })))
        .find(entry => entry.id === Number(thread));
      if (!found) throw new XsiteError('NO_SUCH_THREAD', `No thread ${thread} in the last reading of this module.`);
      const parent = post === undefined ? found.first : found.posts.find(entry => entry.id === Number(post));
      if (!parent) throw new XsiteError('NO_SUCH_POST', `No post ${post} in thread ${thread}.`);
      const body = String(text ?? '').trim();
      if (!body || body.length > MAX_TEXT) {
        throw new XsiteError('INVALID_TEXT', `Give the reply text, at most ${MAX_TEXT} characters.`);
      }
      const subject = line(parent.subject || found.first.subject) || '(no subject)';
      return change(drafts => {
        if (drafts.filter(draft => draft.state === 'draft').length >= MAX_WAITING) {
          throw new XsiteError('TOO_MANY_DRAFTS', 'Post or discard some drafts first.');
        }
        const draft = {
          id: randomBytes(4).toString('hex'), state: 'draft', created: now(),
          moduleId: folder.slice(folder.lastIndexOf('_') + 1), module: line(data.name),
          forumId: found.topic.forumId, topicId: found.topic.id, topic: line(found.topic.title),
          parent: parent.id, to: line(parent.author), thread: found.id,
          subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`, text: body,
        };
        drafts.push(draft);
        return draft;
      });
    },
    // Moves a draft from one of `from` to `state`, or throws: this is what makes a reply go out once.
    move: (id, from, state, note) => change(drafts => {
      const draft = drafts.find(entry => entry.id === id);
      if (!draft || !from.includes(draft.state)) {
        throw new XsiteError('NO_SUCH_DRAFT', 'That draft is gone, already sent or being sent.');
      }
      Object.assign(draft, { state, note, changed: now() });
      return draft;
    }),
  };
}
