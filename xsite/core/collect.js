// Reads one snapshot's worth of data. `get(path)` answers { status, body }.
import { setTimeout as delay } from 'node:timers/promises';
import { XsiteError } from './config.js';
import { plain as text } from './text.js';

const MAX_PAGES = 50;

const passing = status => status === 0 || status === 429 || status >= 500;

// A read that fails in a way that may pass is tried once more.
export const pageGet = (page, pause = 1000) => async path => {
  const ask = () => page.evaluate(async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    return { status: response.status, body: response.ok ? await response.json() : null };
  }, path).catch(() => ({ status: 0, body: null }));
  const answer = await ask();
  if (!passing(answer.status)) return answer;
  // Nothing more can be read, which must not look like sections that failed one by one.
  if (page.isClosed?.()) throw new XsiteError('BROWSER_FAILED', 'The browser closed while xSiTe was being read.');
  await delay(pause);
  return ask();
};

// At most `most` requests in flight, however many are asked for at once. Wrap `get` once, at the outside.
export function atMost(get, most = 4) {
  let free = most;
  const waiting = [];
  return async path => {
    if (free) free -= 1;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      return await get(path);
    } finally {
      if (waiting.length) waiting.shift()();
      else free += 1;
    }
  };
}

// A list, whether it comes as an array or as { Objects, Next }. All pages or a failure.
async function list(get, path) {
  const items = [];
  let next = path;
  for (let count = 0; next && count < MAX_PAGES; count += 1) {
    const { status, body } = await get(next);
    if (status === 403 || status === 404) return { state: 'unavailable', items: [] };
    const page = Array.isArray(body) ? body : body?.Objects;
    if (status !== 200 || !Array.isArray(page)) return { state: 'failed', items: [] };
    items.push(...page);
    next = body.Next;
  }
  return next ? { state: 'failed', items: [] } : { state: 'ok', items };
}

const section = async (get, path, shape) => {
  const found = await list(get, path);
  return { state: found.state, items: found.items.map(shape) };
};

async function assignments(get, base) {
  const found = await list(get, `${base}/dropbox/folders/`);
  let state = found.state;
  const items = await Promise.all(found.items.filter(folder => !folder.IsHidden).map(async folder => {
    const mine = await list(get, `${base}/dropbox/folders/${folder.Id}/submissions/mysubmissions/`);
    if (mine.state === 'failed') state = 'failed';
    const known = mine.state === 'ok';
    const feedback = mine.items.map(entry => entry.Feedback).find(Boolean);
    return {
      id: folder.Id,
      title: folder.Name,
      due: folder.DueDate ?? null,
      // null: xSiTe would not say.
      submitted: known ? mine.items.some(entry => entry.Submissions?.length) : null,
      score: feedback?.Score ?? null,
      feedback: text(feedback?.Feedback),
      instructions: text(folder.CustomInstructions),
    };
  }));
  return { state, items };
}

export async function content(get, base) {
  const { status, body } = await get(`${base}/content/toc`);
  if (status === 403 || status === 404) return { state: 'unavailable', items: [] };
  if (status !== 200 || !Array.isArray(body?.Modules)) return { state: 'failed', items: [] };
  const items = [];
  const walk = (node, trail) => {
    for (const topic of node.Topics ?? []) {
      const file = topic.TypeIdentifier === 'File';
      items.push({
        id: topic.TopicId,
        title: topic.Title,
        section: trail.join(' / '),
        // Broken: the lecturer's file is gone from xSiTe itself.
        type: file && topic.IsBroken ? 'Broken' : file ? (/\.([a-z0-9]{1,5})($|\?)/i.exec(topic.Url ?? '')?.[1] ?? 'file').toLowerCase() :
          topic.TypeIdentifier,
        modified: topic.LastModifiedDate ?? null,
        ...(topic.TypeIdentifier === 'Link' && { url: topic.Url }),
      });
    }
    for (const child of node.Modules ?? []) walk(child, [...trail, child.Title]);
  };
  walk(body, []);
  return { state: 'ok', items };
}

export async function apiRoot(get) {
  const versions = await get('/d2l/api/versions/');
  const le = versions.body?.find?.(product => product.ProductCode === 'le')?.LatestVersion;
  if (!le) throw new XsiteError('UNEXPECTED_RESPONSE', 'xSiTe did not say which data version it speaks.');
  return `/d2l/api/le/${le}`;
}

export async function collect(ask, modules, progress = () => {}) {
  const get = atMost(ask);
  const root = await apiRoot(get);
  const due = modules.length ?
    await list(get, `${root}/content/myItems/due/?orgUnitIdsCSV=${modules.map(module => module.id)}`) :
    { state: 'ok', items: [] };
  const updates = modules.length ?
    await list(get, `${root}/updates/myUpdates/?orgUnitIdsCSV=${modules.map(module => module.id)}`) :
    { state: 'ok', items: [] };
  // null: could not be read. A module without an entry has nothing unread.
  const unread = id => updates.state !== 'ok' ? null :
    updates.items.find(item => String(item.OrgUnitId) === String(id))?.UnreadDiscussions ?? 0;

  const found = [];
  for (const module of modules) {
    progress(found.length, modules.length);
    const base = `${root}/${module.id}`;
    const [announcements, grades, work, quizzes, contents] = await Promise.all([
      section(get, `${base}/news/`, news => ({
        id: news.Id, title: news.Title, posted: news.StartDate ?? news.CreatedDate ?? null, body: text(news.Body),
      })),
      section(get, `${base}/grades/values/myGradeValues/`, grade => ({
        id: grade.GradeObjectIdentifier, title: grade.GradeObjectName, grade: grade.DisplayedGrade ?? '',
        points: grade.PointsNumerator ?? null, outOf: grade.PointsDenominator ?? null,
        comments: text(grade.Comments),
      })),
      assignments(get, base),
      section(get, `${base}/quizzes/`, quiz => ({
        id: quiz.QuizId, title: quiz.Name, opens: quiz.StartDate ?? null,
        due: quiz.DueDate ?? quiz.EndDate ?? null,
      })),
      content(get, base),
    ]);
    found.push({
      id: module.id,
      name: module.name,
      unread: unread(module.id),
      sections: {
        announcements,
        grades,
        assignments: work,
        quizzes,
        due: {
          state: due.state,
          // This list alone gives the module id as text.
          items: due.items.filter(item => String(item.OrgUnitId) === String(module.id)).map(item => ({
            id: item.ItemId, title: item.ItemName, due: item.DueDate ?? item.EndDate ?? null,
            done: Boolean(item.DateCompleted),
          })),
        },
        content: contents,
      },
    });
  }
  return found;
}
