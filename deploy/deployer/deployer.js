// Updates and restarts one app that is not part of this repository, and nothing else. Which app is fixed on the
// server (DEPLOY_DIR, DEPLOY_PROJECT); a caller can only ask to run the job, try it without changing anything, or
// read how the last run went. No path, command or branch comes from a request.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const TAIL = 4000;
const tail = value => (value.length > TAIL ? `…${value.slice(-TAIL)}` : value);

// A Compose project name, and never one of this repository's own, so the job cannot stop the hub that called it.
export function checkProject(project) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw new Error('DEPLOY_PROJECT must be lowercase letters, numbers, - or _.');
  if (/^sit(-|$)/.test(project)) throw new Error('DEPLOY_PROJECT may not be one of this repository\'s own projects.');
  return project;
}

export function checkDir(dir) {
  if (!/^\/[A-Za-z0-9._/-]+$/.test(dir ?? '') || dir.split('/').includes('..')) {
    throw new Error('DEPLOY_DIR must be an absolute path of letters, numbers, ., _, - and /.');
  }
  return dir.replace(/\/+$/, '');
}

export const projectFromDir = dir => dir.split('/').pop().toLowerCase().replace(/[^a-z0-9_-]/g, '-');

const sameToken = (given, token) => {
  const a = Buffer.from(String(given ?? '')), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

// `run(command, args, { cwd, timeoutMs })` resolves to { code, out } and never throws. Tests pass a fake.
export function createDeployer({ dir, project, token, run, now = () => new Date() }) {
  if (!token || token.length < 32) throw new Error('DEPLOY_TOKEN must be set (sit.sh makes one).');
  dir = checkDir(dir);
  project = checkProject(project);
  const git = (args, timeoutMs = 60_000) => run('git', ['-C', dir, ...args], { cwd: dir, timeoutMs });
  const compose = (args, timeoutMs = 60_000) =>
    run('docker', ['compose', '--project-directory', dir, '-p', project, ...args], { cwd: dir, timeoutMs });
  const head = async () => (await git(['rev-parse', '--short', 'HEAD'])).out.trim();

  let last = { state: 'never run' };

  async function dryRun() {
    const fetched = await git(['fetch', '--quiet']);
    if (fetched.code !== 0) return { ok: false, step: 'git fetch', output: tail(fetched.out) };
    const status = await git(['status', '--porcelain', '--untracked-files=no']);
    const coming = await git(['log', '--oneline', '--no-decorate', 'HEAD..@{u}']);
    const config = await compose(['config', '--quiet']);
    return {
      ok: coming.code === 0 && config.code === 0 && !status.out.trim(),
      current: await head(),
      incoming: coming.code === 0 ? coming.out.trim().split('\n').filter(Boolean) : tail(coming.out),
      localChanges: status.out.trim() ? 'The folder has changes of its own, so a pull would be refused.' : 'none',
      composeFile: config.code === 0 ? 'valid' : tail(config.out),
      changed: 'nothing',
    };
  }

  async function job() {
    const before = await head();
    const steps = [
      ['git pull', () => git(['pull', '--ff-only', '--quiet'], 120_000)],
      ['docker compose up', () => compose(['up', '-d', '--build', '--remove-orphans'], 15 * 60_000)],
    ];
    let output = '';
    for (const [step, action] of steps) {
      last.step = step;
      const result = await action();
      output += `$ ${step}\n${result.out}\n`;
      if (result.code !== 0) {
        last = { ...last, state: 'failed', ok: false, finished: now().toISOString(), before, after: await head(),
          output: tail(output) };
        return;
      }
    }
    last = { ...last, state: 'done', ok: true, finished: now().toISOString(), before, after: await head(),
      output: tail(output) };
  }

  function start() {
    if (last.state === 'running') return { started: false, reason: 'A run is already going.', since: last.started };
    last = { state: 'running', started: now().toISOString(), step: 'starting' };
    job().catch(error => { last = { ...last, state: 'failed', ok: false, finished: now().toISOString(),
      output: error.message }; });
    return { started: true, note: 'Read deploy status in a minute or two; a rebuild can take several.' };
  }

  async function status() {
    const ps = await compose(['ps', '--format', '{{.Service}}: {{.State}} ({{.Status}})']);
    const logs = last.state === 'running' ? { out: '' } :
      await compose(['logs', '--tail', '30', '--no-color', '--no-log-prefix']);
    return { project, lastRun: last, containers: ps.out.trim() || '(none)', recentLogs: tail(logs.out.trim()) };
  }

  return createServer(async (request, response) => {
    const reply = (code, body) => response.writeHead(code, { 'content-type': 'application/json' })
      .end(JSON.stringify(body));
    try {
      const path = new URL(request.url, 'http://local').pathname;
      if (path === '/health') return reply(200, { ok: true });
      const bearer = (request.headers.authorization ?? '').replace(/^Bearer /, '');
      if (!sameToken(bearer, token)) return reply(403, { error: 'Forbidden' });
      if (request.method !== 'POST') return reply(405, { error: 'Method not allowed' });
      let raw = '';
      for await (const chunk of request) { raw += chunk; if (raw.length > 1024) return reply(413, { error: 'Too large' }); }
      const body = raw ? JSON.parse(raw) : {};
      if (path === '/deploy') return reply(200, body.dry_run === true ? await dryRun() : start());
      if (path === '/status') return reply(200, await status());
      return reply(404, { error: 'Not found' });
    } catch (error) {
      console.error(error.message);
      if (!response.headersSent) reply(500, { error: 'Server error' });
    }
  });
}
