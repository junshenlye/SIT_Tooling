// Everything the tool can do, in one place. The MCP and Telegram layers only call these.
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { activity } from '../core/activity.js';
import { addFile, checked, dropFile, sortOut, typeOf, withoutNames } from '../core/added.js';
import { SNAPSHOT_DIR, XsiteError } from '../core/config.js';
import { filePath, listFiles, outline, readText } from '../core/files.js';
import { countedIn, fileTitles, findFiles, numbersIn, rankFiles, repair, vocabulary } from '../core/find.js';
import { PAGE, checkFinding, createSearchLog } from '../core/finding.js';
import { index } from '../core/forums.js';
import { checkup, failedRefresh, healthReport, markTold, prepare, readingDue, staleness } from '../core/health.js';
import { findModule, readBrief, readOverview, readThread } from '../core/library.js';
import { isCurrent } from '../core/modules.js';
import { evict, evictedId, keepDays, used } from '../core/retention.js';
import * as session from '../core/session.js';
import { hints, search } from '../core/search.js';
import { trimesters } from '../core/catalog.js';
import { createShelf } from '../core/shelf.js';
import { isTranscript, NOTE } from '../core/transcript.js';
import { folderFor } from '../core/snapshot.js';
import { describeRecordings, loadRecordings } from '../core/zoom.js';

const CODE_WAIT = 3 * 60_000;
const QUICK = 4 * 60_000; // Less than a client waits, so that it hears why.
const LONG = 30 * 60_000; // A refresh, a whole module, or a sign-in that waits for a code.
const CATCH_UP_GAP = 60 * 60_000; // Between readings that nobody asked for.
const SEND_LIMIT = 48 * 1024 * 1024; // Telegram refuses bigger documents from a bot.

export function createService({ xsite = session, root = SNAPSHOT_DIR, now = Date.now, patience = 45_000, auto, days = keepDays(),
  transcripts = process.env.XSITE_TRANSCRIPTS === '1', zoom = process.env.XSITE_ZOOM === '1', quickMs = QUICK, longMs = LONG, graceMs = 15_000,
  onWedged = () => {}, catchUp = false } = {}) {
  const shelf = createShelf(root, now);
  const searches = createSearchLog(root, now);
  // One browser at a time: two would write the saved session and the snapshot over each other.
  let queue = Promise.resolve();
  // A job that overruns has its browser closed and is not repeated. One that survives even that is wedged: onWedged
  // restarts the process, because the next job would run beside it. `inTime` throws once the job has overrun.
  async function limited(task, ms) {
    let expired = false;
    let giveUp;
    let kill;
    const inTime = () => {
      if (expired) throw new XsiteError('TIMEOUT', 'xSiTe took too long and was stopped. Try again later.');
    };
    const wedged = new Promise((_, reject) => { giveUp = reject; });
    const timer = setTimeout(() => {
      expired = true;
      void xsite.stop?.().catch(() => {});
      kill = setTimeout(() => {
        onWedged();
        giveUp(new XsiteError('TIMEOUT', 'xSiTe took too long and would not stop.'));
      }, graceMs);
    }, ms);
    try {
      return await Promise.race([task(inTime), wedged]);
    } finally {
      clearTimeout(timer);
      clearTimeout(kill);
      inTime();
    }
  }
  const inTurn = (task, ms = quickMs) => {
    const result = queue.then(() => limited(task, ms));
    queue = result.catch(() => {});
    return result;
  };

  // If the session has expired and automatic sign-in is on: sign in, then run the task once more.
  // Call inside inTurn, with its `inTime`.
  async function signedIn(inTime, task) {
    inTime();
    try {
      return await task();
    } catch (error) {
      if (!error.expired || !await auto?.enabled()) throw error;
      inTime();
      await auto.signIn(error.expired.signedInAt);
      inTime();
      return task();
    }
  }

  async function status() {
    const found = await xsite.check();
    if (found.state !== 'expired' || !await auto?.enabled()) return found;
    // Only looking: a sign-in could end the owner's own session, so it waits until there is something to read.
    const stuck = await auto.stuck(found.signedInAt);
    return stuck ? { ...found, error: stuck.code, message: stuck.message } : { ...found, auto: true };
  }

  // Only in modules that xSiTe still serves: a closed module's files could not be fetched again.
  async function clearOldFiles() {
    for (const module of (await xsite.modules()).filter(module => isCurrent(module, now()))) {
      const folder = await folderFor(root, module);
      await evict(folder, days, now(), await shelf.savedIn(folder));
    }
  }

  const fetchFiles = (folder, ids) => notDuringRefresh() ?? inTurn(inTime => signedIn(inTime, () =>
    xsite.download({ moduleId: /_(\d+)$/.exec(folder)?.[1], ids, snapshotDir: root })));

  // By name, or by the words a person would use. One that was never saved is fetched.
  async function locate(folder, file) {
    // The title on xSiTe goes before a similar file name: the two can disagree.
    const asked = String(file ?? '').trim().toLowerCase();
    const titled = (await fileTitles(folder)).filter(entry => entry.name && entry.title.toLowerCase() === asked);
    if (titled.length === 1 && !(await listFiles(folder)).some(name => name.toLowerCase() === asked)) {
      return filePath(folder, titled[0].name);
    }
    let part; // "week 5 lecture" is a part of a transcript's name, but it can also mean the slides.
    try {
      const found = await filePath(folder, file);
      if (!isTranscript(found.name) || asked.includes('transcript') || asked === found.name.toLowerCase()) return found;
      part = found;
      throw new XsiteError('NO_SUCH_FILE', 'Not by its name alone.');
    } catch (error) {
      if (error.code !== 'NO_SUCH_FILE') throw error;
      const all = await findFiles(folder, file);
      const top = all.filter(entry => entry.score === all[0].score);
      const best = all.length === 1 || (top.length === 1 && top[0].sure) ? top : all; // Otherwise the caller chooses.
      if (!best.length && part) return part;
      if (!best.length) throw error;
      if (best.length > 1) {
        throw new XsiteError('SEVERAL_FILES', `Several files match: ${best.slice(0, 15).map(entry => entry.title).join(', ')}`);
      }
      const [{ id, name }] = best;
      if (name) return filePath(folder, name);
      await fetchFiles(folder, [String(id)]);
      const got = (await findFiles(folder, file)).find(entry => entry.id === id)?.name;
      if (!got) throw new XsiteError('NO_SUCH_FILE', `xSiTe lists "${best[0].title}" but did not give it.`);
      return filePath(folder, got);
    }
  }

  // Every file saved and its text taken out, so a search covers the whole module without anyone asking first.
  async function gather(downloads) {
    const prepared = new Map();
    for (const { folder } of downloads.filter(entry => entry.folder)) {
      let found = await prepare(folder);
      if (found.cleared.length) { // Cleared before its text was kept.
        const ids = (await Promise.all(found.cleared.map(name => evictedId(folder, name)))).filter(id => id !== null);
        await xsite.download({ moduleId: /_(\d+)$/.exec(folder)?.[1], ids, snapshotDir: root });
        found = await prepare(folder);
      }
      prepared.set(folder, found);
    }
    return prepared;
  }

  // The path of a downloaded file, fetching it again first if it was cleared.
  async function available(module, file) {
    const folder = await moduleFolder(module);
    let found = await locate(folder, file);
    const id = await evictedId(folder, found.name);
    if (id !== null) {
      await fetchFiles(folder, [id]);
      found = await filePath(folder, found.name);
      if (await evictedId(folder, found.name) !== null) {
        throw new XsiteError('NO_SUCH_FILE', `${found.name} was cleared to save space and xSiTe would not give it again.`);
      }
    }
    await used(found.path);
    // Only a convenience: the file is handed over even if this cannot be written down.
    await shelf.opened(folder, found.name).catch(() => {});
    return { folder, ...found };
  }

  let running; // The refresh under way.
  let last; // How the newest refresh ended.
  let tried = -Infinity; // When the newest refresh was started.
  function startRefresh() {
    if (!running) tried = now();
    // Each step signs in by itself if it must: running the first ones twice would make new posts look old.
    running ??= inTurn(async inTime => {
      const taken = await signedIn(inTime, () => xsite.snapshot({ snapshotDir: root }));
      const { failed } = await signedIn(inTime, () => xsite.allForums({ snapshotDir: root }));
      const downloads = await signedIn(inTime, () => xsite.download({ snapshotDir: root }));
      // Before the text is taken out, so that new transcripts can be searched. Failing here loses nothing else.
      const recordings = !zoom ? [] : await signedIn(inTime, () => xsite.recordings({ snapshotDir: root })).catch(error => {
        console.error(`Zoom recordings were not read: ${error.code ?? 'FAILED'}`);
        return [{ name: 'All modules', state: 'failed' }];
      });
      const prepared = await signedIn(inTime, () => gather(downloads));
      inTime();
      const { problems, fresh } = await checkup({ root, modules: taken?.modules, downloads, failedForums: failed, prepared, recordings, now: now(),
        // The files were read, so a failure here is only a lost measurement.
        finding: await tryFinding().catch(error => { console.error(`Search was not tried: ${error.message}`); }) });
      inTime();
      // Files that stay a day longer are no reason to call the reading failed.
      if (days) await clearOldFiles().catch(error => console.error(`Old files were not cleared: ${error.message}`));
      return { at: now(), problems, fresh };
    }, longMs).then(
      done => (last = { state: 'done', ...done }),
      async error => {
        const message = error instanceof XsiteError ? error.message : 'The refresh failed.';
        if (!(error instanceof XsiteError)) console.error(error);
        await failedRefresh(message, root, now());
        return (last = { state: 'failed', at: now(), error: error.code ?? 'FAILED', message });
      },
    ).finally(() => { running = undefined; });
    return running;
  }

  // Waiting for a whole refresh would take longer than a caller waits.
  function notDuringRefresh() {
    if (running || fetching) throw new XsiteError('BUSY', 'xSiTe is being read right now, new files and forums included. Try again in a minute.');
  }

  let fetching; // { key, job } while Zoom is being read for a caller.
  let fetchFailed; // Why the newest one failed, for a caller that did not wait.
  async function getRecording({ module, id }) {
    if (!zoom) throw new XsiteError('ZOOM_OFF', 'Reading Zoom recordings is switched off on the server.');
    const folder = await moduleFolder(module);
    const key = `${folder} ${id ?? ''}`;
    if (fetching?.key !== key) {
      if (id !== undefined) { // A transcript that is already here needs neither xSiTe nor a sign-in.
        const file = (await loadRecordings(folder)).items[id]?.file;
        if (file && (await listFiles(folder)).includes(file)) return { state: 'done', file };
      }
      notDuringRefresh();
      const moduleId = /_(\d+)$/.exec(folder)?.[1];
      fetchFailed = undefined;
      const job = inTurn(inTime => signedIn(inTime, () =>
        xsite.recordings({ moduleId, id: id === undefined ? undefined : String(id), max: 5, snapshotDir: root })), longMs)
        .finally(() => { fetching = undefined; });
      job.catch(error => { fetchFailed = error instanceof XsiteError ? error.message : 'Reading Zoom failed.'; });
      fetching = { key, job };
    }
    let timer;
    const waited = new Promise(resolve => { timer = setTimeout(resolve, patience); });
    const done = await Promise.race([fetching.job, waited]).finally(() => clearTimeout(timer));
    if (!done) return { state: 'running', message: 'Still reading Zoom. List the recordings again in a few minutes.' };
    if (!done.length) throw new XsiteError('NOT_CURRENT', 'xSiTe no longer has that module open, so its Zoom page is not read.');
    if (done[0].state === 'failed') throw new XsiteError('ZOOM_FAILED', 'The Zoom page of that module could not be read.');
    if (done[0].state === 'none') return 'xSiTe shows no Zoom recordings for that module.';
    return describeRecordings(root, folder);
  }

  // For the user to watch with. The answer goes to the caller only: nothing of it is kept here.
  async function getPasscode({ module, id }) {
    if (!zoom) throw new XsiteError('ZOOM_OFF', 'Reading Zoom recordings is switched off on the server.');
    const folder = await moduleFolder(module);
    const { items, page } = await loadRecordings(folder);
    if (!Object.hasOwn(items, String(id))) {
      throw new XsiteError('NO_SUCH_RECORDING', 'No recording of that module has that id. List the recordings first.');
    }
    const { date, link: saved } = items[id];
    notDuringRefresh();
    const moduleId = /_(\d+)$/.exec(folder)?.[1];
    const found = await inTurn(inTime => signedIn(inTime, () => xsite.passcode({ moduleId, id: String(id), link: saved })));
    return { date, passcode: found.passcode, ...(found.link ? { link: found.link } :
      { zoomPage: page, note: 'No direct link was found. The recording is on the Zoom page of the module in xSiTe.' }) };
  }

  let signing; // { asked, done, answer, said }
  function startSignIn() {
    let asked;
    const state = { said: '' };
    state.asked = new Promise(resolve => { asked = resolve; });
    const askCode = () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new XsiteError('NO_CODE', 'No code arrived in time.')), CODE_WAIT);
      timer.unref?.();
      state.answer = code => { clearTimeout(timer); state.answer = undefined; resolve(code); };
      asked({ state: 'code_needed', message: state.said });
    });
    state.done = inTurn(() => xsite.login({ askCode, say: text => { state.said = text; } }), longMs)
      .then(async () => {
        await auto?.dismiss().catch(() => {});
        return { state: 'signed_in' };
      }).finally(() => { if (signing === state) signing = undefined; });
    state.done.catch(() => {});
    return state;
  }

  // With `catchUp`, a reading that is over a day old is replaced in the background, whether or not the server was on
  // when the daily one was due. The answer does not wait: it comes from disk and says that a reading is under way.
  async function note() {
    if (catchUp && !running && !signing && now() - tried >= CATCH_UP_GAP && await readingDue(root, now()) &&
      // Looked at again: several answers can be asked for at once.
      !running && now() - tried >= CATCH_UP_GAP && (await folders()).length) void startRefresh();
    return staleness(root, now(), Boolean(running));
  }
  // An answer from an old reading says so.
  const dated = async text => (await Promise.all([note(), text])).join('');
  const moduleFolder = module => findModule(String(module ?? ''), root);
  const folders = async () => (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory()).map(entry => entry.name);
  // The modules to look in first: the favourites. With none in the newest trimester, also everything of that trimester,
  // so that favourites of a trimester that is over never hide the new one.
  const focusOf = (terms, favourites) => {
    const chosen = favourites.filter(folder => terms.has(folder));
    const current = [...terms.keys()].filter(folder => terms.get(folder).current);
    return new Set(chosen.some(folder => terms.get(folder).current) ? chosen : [...chosen, ...current]);
  };
  // An older module says from when it is.
  const named = (folder, terms) => {
    const { current, term } = terms.get(folder) ?? { current: true };
    return `${label(folder)}${!current && term ? ` (${term})` : ''}`;
  };
  const label = folder => folder.replace(/_\d+$/, '').replaceAll('-', ' ').replace(/ (AY)?\d{4}( \d{2,4})?( T\d)?$/, '').trim();

  // Every file that is here, by module. Only modules with files count, so a trimester starts with its first files.
  async function library() {
    const all = await Promise.all((await folders()).map(async folder =>
      [folder, (await fileTitles(`${root}/${folder}`)).filter(file => file.name)]));
    const files = new Map(all.filter(([, list]) => list.length));
    const terms = trimesters([...files.keys()]);
    const { saved, recent, favourites } = await shelf.load();
    return { files, terms, focus: focusOf(terms, favourites), saved, recent, favourites };
  }
  // The files that fit, best first, in every module or in one.
  function rank({ files, terms }, query, only) {
    const found = [...files].filter(([folder]) => !only || folder === only).flatMap(([folder, list]) =>
      rankFiles(list, query, label(folder)).map(file => ({ module: folder, label: named(folder, terms), folder: file.section,
        file: file.name, title: file.shown.title, byName: file.byName, score: file.score, loose: file.loose })));
    const exact = found.filter(entry => !entry.loose);
    return { loose: !exact.length, fitting: (exact.length ? exact : found).sort((a, b) => b.score - a.score)
      .map(({ loose, ...entry }) => entry) };
  }
  // As `rank`, and when nothing fits, again without typing mistakes and extra words. `taken` is what was looked for then.
  function look(shown, query, only) {
    const first = rank(shown, query, only);
    if (first.fitting.length) return first;
    shown.known ??= [...shown.files].reduce((known, [folder, list]) => vocabulary(list, label(folder), known), new Map());
    const taken = repair(query, shown.known);
    return taken ? { ...rank(shown, taken, only), loose: true, taken } : first;
  }
  // Nothing for "1103 week 6": the weeks that this one module does have, or null when the words fit several modules.
  function missing(shown, query, only) {
    const asked = countedIn(query);
    if (!asked) return null;
    const there = new Map();
    for (const { module, title } of rank(shown, asked.without, only).fitting) {
      for (const number of numbersIn(title, asked.unit)) there.set(module, (there.get(module) ?? new Set()).add(number));
    }
    if (there.size !== 1) return null;
    const [[module, has]] = there;
    return { unit: asked.unit, number: asked.number, has: [...has].sort((a, b) => a - b), module, label: named(module, shown.terms),
      words: asked.without };
  }
  async function tryFinding() {
    const shown = await library();
    const files = [...shown.files].flatMap(([module, list]) => list.map(file => ({ module, file: file.name, title: file.shown.title })));
    return checkFinding({ files, rank: (query, only) => look(shown, query, only).fitting, log: searches, now: now() });
  }

  return {
    // Reading what is already on disk.
    overview: () => dated(readOverview(root)),
    activity: () => dated(activity(root, now())),
    module: ({ module, part, offset = 0 }) =>
      dated(readBrief(String(module ?? ''), part, Math.max(0, Number(offset) || 0), root)),
    search: input => dated(search(input, root)),
    hints: ({ module }) => dated(hints({ module: String(module ?? '') }, root)),
    // `told`: problems that the owner has now heard about.
    async health({ told } = {}) {
      if (Array.isArray(told)) await markTold(told.map(String), root);
      return healthReport(root, now());
    },
    // Files that match a person's words, for buttons on Telegram, and which modules they are in. With `module`, only
    // there. Otherwise the modules in focus go first, and `elsewhere` counts the rest, which `all` includes.
    async find({ query, module, from = 0, all = false }) {
      const only = module && basename(await moduleFolder(module));
      const shown = await library();
      const { loose, fitting, taken } = look(shown, query, only);
      const near = fitting.filter(entry => shown.focus.has(entry.module));
      const best = only || all || !near.length ? fitting : near;
      if (!best.length) await searches.nothing(String(query)).catch(() => {});
      const modules = new Map();
      for (const { module: folder, label: name } of best) {
        modules.set(folder, { module: folder, label: name, count: (modules.get(folder)?.count ?? 0) + 1 });
      }
      return { loose, ...(taken && { taken }), total: best.length, elsewhere: fitting.length - best.length, modules: [...modules.values()],
        files: best.slice(from, from + PAGE).map(({ score, ...entry }) => entry),
        ...(!best.length && { missing: missing(shown, taken ?? query, only) }) };
    },
    files: async ({ module }) => listFiles(await moduleFolder(module)),
    async read({ module, file, offset = 0, pages, outline: short }) {
      const folder = await moduleFolder(module);
      const { name, path } = await locate(folder, file);
      const take = () => short ? outline(folder, name) : readText(folder, name, Math.max(0, Number(offset) || 0), pages);
      // The text of a cleared file is still here, so reading it needs neither xSiTe nor a sign-in.
      const text = await take().catch(async error => {
        if (error.code !== 'NO_SUCH_FILE') throw error;
        await available(basename(folder), name);
        return take();
      });
      await used(path);
      await shelf.opened(folder, name).catch(() => {});
      const title = (await fileTitles(folder)).find(entry => entry.name === name)?.title ?? name;
      const plain = value => value.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, '');
      const said = isTranscript(name) ? `${text}\n\n${NOTE}` : text;
      return plain(title) === plain(name) ? said : `On xSiTe this is titled "${title}".\n${said}`;
    },
    thread: ({ module, thread }) => readThread(module, thread, root),
    // What /files shows. `module` in each answer is the folder name, which names one module exactly.
    async shelf() {
      const { files, terms, focus, saved, recent, favourites } = await library();
      const liked = folder => favourites.includes(folder);
      const show = entries => entries.flatMap(entry => {
        const file = files.get(entry.folder)?.find(({ name }) => name === entry.name);
        return file ? [{ module: entry.folder, file: entry.name, label: named(entry.folder, terms), folder: file.section, title: file.shown.title }] : [];
      });
      return { saved: show(saved), recent: show(recent),
        modules: [...terms].sort(([a, one], [b, two]) => liked(b) - liked(a) || two.current - one.current || two.order - one.order || (a < b ? -1 : 1))
          .map(([folder]) => ({ module: folder, label: named(folder, terms), favourite: liked(folder), focus: focus.has(folder), count: files.get(folder).length })) };
    },
    async favourite({ module, on = true }) {
      await shelf.favourite(await moduleFolder(module), Boolean(on));
      return { state: on ? 'added' : 'removed' };
    },
    async catalog({ module }) {
      const files = (await fileTitles(await moduleFolder(module))).filter(file => file.name);
      return files.map(({ name, section, shown }) => ({ file: name, folder: section, ...shown }))
        .sort((a, b) => a.title.localeCompare(b.title, 'en', { numeric: true }));
    },
    // Keeps a file under Saved, fetching it first if it was cleared, or takes it off again.
    async pin({ module, file, remove = false }) {
      if (remove) {
        const folder = await moduleFolder(module);
        const { name } = await filePath(folder, file);
        await shelf.remove(folder, name);
        return { state: 'removed', file: name };
      }
      const { folder, name } = await available(module, file);
      await shelf.save(folder, name);
      return { state: 'saved', file: name };
    },
    // `words`: what the owner typed to get here, which makes it a test for the next refresh.
    async file({ module, file, words }) {
      const { folder, name, path } = await available(module, file);
      if (words) {
        const place = look(await library(), words, basename(folder)).fitting.findIndex(entry => entry.file === name);
        if (place >= 0) await searches.found(String(words), basename(folder), name, place).catch(() => {});
      }
      if ((await stat(path)).size > SEND_LIMIT) throw new XsiteError('TOO_LARGE', `${name} is too large to send.`);
      return { name, data: (await readFile(path)).toString('base64') };
    },

    recordings: async ({ module }) => dated(describeRecordings(root, module ? await moduleFolder(module) : undefined)
      .then(text => fetchFailed ? `${text}\n\nThe last fetch failed: ${fetchFailed}` : text)),

    // Reading xSiTe.
    due: async () => ({ due: await readingDue(root, now()) }),
    zoom: getRecording,
    passcode: getPasscode,
    status: () => running || signing || fetching ? Promise.resolve({ state: 'busy', last }) :
      inTurn(async () => ({ ...await status(), last, health: await healthReport(root, now()) })),
    async refresh() {
      const job = startRefresh();
      let timer;
      const waited = new Promise(resolve => { timer = setTimeout(resolve, patience, { state: 'running' }); });
      return Promise.race([job, waited]).finally(() => clearTimeout(timer));
    },
    download: async ({ module }) => notDuringRefresh() ?? inTurn(inTime => signedIn(inTime, async () => {
      const id = /_(\d+)$/.exec(String(module ?? ''))?.[1]; // A folder name, from /files.
      const done = await xsite.download({ ...(id ? { moduleId: id } : { match: String(module ?? '') }), snapshotDir: root });
      return done.map(({ folder, ...entry }) => entry);
    }), longMs),
    forums: async ({ module }) => notDuringRefresh() ?? inTurn(inTime => signedIn(inTime, async () =>
      index(await xsite.forums({ match: String(module ?? ''), snapshotDir: root }), 40))),

    // For the owner only.
    async login() {
      signing ??= startSignIn();
      return Promise.race([signing.asked, signing.done]);
    },
    async code({ code }) {
      if (!signing?.answer) throw new XsiteError('NO_CODE_WANTED', 'No sign-in is waiting for a code.');
      const current = signing;
      current.answer(String(code ?? ''));
      return current.done;
    },
    // A transcript that the owner sent. The caption says the module and what it is; without a clear module it asks.
    // With nothing given it only says whether it takes transcripts. An experiment, so off unless it is switched on.
    async addfile({ name, caption, data, module }) {
      if (!transcripts) throw new XsiteError('EXPERIMENT_OFF', 'Reading lecture transcripts is an experiment and is switched off.');
      if (name === undefined && data === undefined) return { state: 'ready' };
      const bytes = checked(name, data);
      const terms = trimesters((await folders()).sort());
      const modules = [...terms].sort(([, a], [, b]) => b.current - a.current || b.order - a.order)
        .map(([folder, { current }]) => ({ module: folder, label: named(folder, terms), current }));
      if (module !== undefined && !terms.has(module)) throw new XsiteError('NO_SUCH_MODULE', 'That module is not here.');
      const own = basename(String(name), extname(name));
      const found = sortOut(caption || own, modules, module);
      if (!found.module || (!caption && !module)) {
        const likely = caption && found.likely.length ? found.likely : modules;
        return { state: 'ask', modules: likely.slice(0, 50).map(({ current, ...entry }) => entry) };
      }
      const title = found.title && caption ? found.title : withoutNames(sortOut(own, modules, found.module).title);
      const done = await addFile(join(root, found.module), { title, type: typeOf(name), bytes, now: now() });
      return { ...done, module: found.module, label: named(found.module, terms) };
    },
    async dropfile({ module, file }) {
      if (!(await folders()).includes(module)) throw new XsiteError('NO_SUCH_MODULE', 'That module is not here.');
      return dropFile(join(root, module), file);
    },
    // A message for the owner from the automatic sign-in, if one is waiting.
    notice: async ({ seen }) => (await auto?.notice(seen)) ?? null,
  };
}
