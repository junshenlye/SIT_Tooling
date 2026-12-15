// Reads one snapshot's worth of data. `get(path)` answers { status, body }.
import { setTimeout as delay } from 'node:timers/promises';
import { XsiteError } from './config.js';
import { plain as text } from './text.js';

const MAX_PAGES = 50;

const passing = status => status === 0 || status === 429 || status >= 500;

// A read that fails in a way that may pass is tried once more.
export const pageGet = (page, pause = 1000) => async path => {
  const ask = () => page.evaluate(async url => {
    const response = await fetch(url);
    return { status: response.status, body: response.ok ? await response.json() : null };
  }, path).catch(() => ({ status: 0, body: null }));
  const answer = await ask();
  if (!passing(answer.status)) return answer;
  await delay(pause);
  return ask();
};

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

// Files attached to an assignment or an announcement.
const attached = item => (item.Attachments ?? []).map(file => ({ id: file.FileId, name: file.FileName }));

const section = async (get, path, shape) => {
  const found = await list(get, path);
  return { state: found.state, items: found.items.map(shape) };
};

async function assignments(get, base) {
  const found = await list(get, `${base}/dropbox/folders/`);
  const items = [];
  let state = found.state;
  for (const folder of found.items.filter(folder => !folder.IsHidden)) {
    const mine = await list(get, `${base}/dropbox/folders/${folder.Id}/submissions/mysubmissions/`);
    if (mine.state === 'failed') state = 'failed';
    const feedback = mine.items.map(entry => entry.Feedback).find(Boolean);
    items.push({
      id: folder.Id,
      title: folder.Name,
      due: folder.DueDate ?? null,
      score: feedback?.Score ?? null,
      feedback: text(feedback?.Feedback),
      instructions: text(folder.CustomInstructions),
      files: attached(folder),
    });
  }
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
        type: file ? (/\.([a-z0-9]{1,5})($|\?)/i.exec(topic.Url ?? '')?.[1] ?? 'file').toLowerCase() :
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

const dueItems = async (get, root, id) => {
  const found = await list(get, `${root}/content/myItems/due/?orgUnitIdsCSV=${id}`);
  return { state: found.state, items: found.items.filter(item => String(item.OrgUnitId) === String(id))
    .map(item => ({ id: item.ItemId, title: item.ItemName, due: item.DueDate ?? item.EndDate ?? null })) };
};

// Everything xSiTe lists about one module, apart from its forums and the files themselves.
export async function collectModule(get, root, module) {
  const base = `${root}/${module.id}`;
  return {
    id: module.id,
    name: module.name,
    code: module.code ?? '',
    start: module.start ?? null,
    end: module.end ?? null,
    sections: {
      announcements: await section(get, `${base}/news/`, news => ({
        id: news.Id, title: news.Title, posted: news.StartDate ?? news.CreatedDate ?? null, body: text(news.Body),
        files: attached(news),
      })),
      grades: await section(get, `${base}/grades/values/myGradeValues/`, grade => ({
        id: grade.GradeObjectIdentifier, title: grade.GradeObjectName, grade: grade.DisplayedGrade ?? '',
        points: grade.PointsNumerator ?? null, outOf: grade.PointsDenominator ?? null,
        comments: text(grade.Comments),
      })),
      assignments: await assignments(get, base),
      quizzes: await section(get, `${base}/quizzes/`, quiz => ({
        id: quiz.QuizId, title: quiz.Name, opens: quiz.StartDate ?? null, due: quiz.DueDate ?? quiz.EndDate ?? null,
      })),
      due: await dueItems(get, root, module.id),
      content: await content(get, base),
    },
  };
}
