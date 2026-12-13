// What does xSiTe's data interface hand over for your current modules? Read-only.
// Prints statuses, counts, field names and file types only: no names, marks, text or contents.
import { isCurrent, readModules } from '../core/modules.js';
import { withSession } from '../core/session.js';

async function survey(page) {
  const modules = (await readModules(page)).filter(module => isCurrent(module));
  const get = path => page.evaluate(async url => {
    const response = await fetch(url);
    const type = response.headers.get('content-type') ?? '';
    return { status: response.status, body: response.ok && type.includes('json') ? await response.json() : null };
  }, path).catch(() => ({ status: 'failed', body: null }));
  // Headers only: the download is cancelled before the body is read.
  const head = path => page.evaluate(async url => {
    const stop = new AbortController();
    const response = await fetch(url, { signal: stop.signal });
    const answer = `${response.status} ${(response.headers.get('content-type') ?? '').split(';')[0]}`;
    stop.abort();
    return answer;
  }, path).catch(() => 'failed');

  const { body: versions } = await get('/d2l/api/versions/');
  const version = code => versions.find(product => product.ProductCode === code).LatestVersion;
  const le = `/d2l/api/le/${version('le')}`;
  const report = {};
  const listOf = body => Array.isArray(body) ? body : body?.Objects ?? body?.Items ?? null;

  async function probe(label, path) {
    const { status, body } = await get(path);
    const entry = report[label] ??= { statuses: {}, items: 0, fields: new Set() };
    entry.statuses[status] = (entry.statuses[status] ?? 0) + 1;
    const list = listOf(body);
    if (list) entry.items += list.length;
    for (const key of Object.keys((list ? list[0] : body) ?? {})) entry.fields.add(key);
    return list ?? body;
  }

  const fileTypes = {};
  const downloads = {};
  for (const { id } of modules) {
    const ou = `${le}/${id}`;
    const toc = await probe('content outline', `${ou}/content/toc`);
    const topics = [];
    const walk = node => {
      topics.push(...node.Topics ?? []);
      (node.Modules ?? []).forEach(walk);
    };
    if (toc) walk(toc);
    for (const topic of topics) {
      const extension = topic.TypeIdentifier === 'File' ?
        (/\.([a-z0-9]{1,5})($|\?)/i.exec(topic.Url ?? '')?.[1] ?? 'other').toLowerCase() : topic.TypeIdentifier;
      fileTypes[extension] = (fileTypes[extension] ?? 0) + 1;
    }
    const file = topics.find(topic => topic.TypeIdentifier === 'File');
    if (file) {
      const answer = await head(`${ou}/content/topics/${file.TopicId}/file`);
      downloads[answer] = (downloads[answer] ?? 0) + 1;
    }
    await probe('announcements', `${ou}/news/`);
    await probe('grades', `${ou}/grades/values/myGradeValues/`);
    await probe('final grade', `${ou}/grades/final/values/myGradeValue`);
    const folders = await probe('assignments', `${ou}/dropbox/folders/`);
    if (folders?.[0]) {
      await probe('my submissions', `${ou}/dropbox/folders/${folders[0].Id}/submissions/mysubmissions/`);
    }
    await probe('quizzes', `${ou}/quizzes/`);
    await probe('calendar events', `${ou}/calendar/events/`);
    await probe('checklists', `${ou}/checklists/`);
    const forums = await probe('forums', `${ou}/discussions/forums/`);
    for (const forum of (forums ?? []).slice(0, 3)) {
      const list = await probe('forum topics', `${ou}/discussions/forums/${forum.ForumId}/topics/`);
      if (list?.[0]) {
        await probe('forum posts', `${ou}/discussions/forums/${forum.ForumId}/topics/${list[0].TopicId}/posts/`);
      }
    }
  }
  await probe('due items', `${le}/content/myItems/due/?orgUnitIdsCSV=${modules.map(module => module.id)}`);
  await probe('recent updates', `${le}/updates/myUpdates/?orgUnitIdsCSV=${modules.map(module => module.id)}`);

  return { modules: modules.length, report, fileTypes, downloads, versions: { le: version('le') } };
}

const result = await withSession(async page => ({ found: await survey(page) }));
if (!result.found) {
  console.log('Not signed in. Run: node cli/xsite.js login');
  process.exitCode = 1;
} else {
  const { modules, report, fileTypes, downloads, versions } = result.found;
  console.log(`Session: ${result.state}. Current modules: ${modules}. le ${versions.le}`);
  for (const [label, { statuses, items, fields }] of Object.entries(report)) {
    console.log(`\n${label}: status ${JSON.stringify(statuses)}, ${items} items\n  ${[...fields].join(', ')}`);
  }
  console.log(`\ncontent by type: ${JSON.stringify(fileTypes)}`);
  console.log(`one file per module, headers only: ${JSON.stringify(downloads)}`);
}
