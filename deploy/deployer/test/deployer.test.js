import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { checkDir, checkProject, createDeployer, projectFromDir } from '../deployer.js';

const TOKEN = 'a'.repeat(64);
const DIR = '/srv/apps/demo-app';

// Records every command instead of running it. `answers` decides what a command returns.
function fakeRun(answers = {}) {
  const calls = [];
  const run = async (command, args) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    for (const [part, result] of Object.entries(answers)) if (line.includes(part)) return result;
    return { code: 0, out: line.includes('rev-parse') ? 'abc1234\n' : '' };
  };
  return { run, calls };
}

async function start(t, options = {}) {
  const fake = options.fake ?? fakeRun(options.answers);
  const server = createDeployer({ dir: DIR, project: 'demo-app', token: TOKEN, run: fake.run, ...options.config });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body, token = TOKEN) => {
    const response = await fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { base, post, calls: fake.calls };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('refuses a wrong or missing token, and anything but POST', async t => {
  const { base, post, calls } = await start(t);
  assert.equal((await post('/deploy', {}, 'b'.repeat(64))).status, 403);
  assert.equal((await post('/deploy', {}, '')).status, 403);
  assert.equal((await fetch(`${base}/status`, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 405);
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.deepEqual(calls, []);
});

test('a dry run fetches and checks, and never pulls or restarts', async t => {
  const { post, calls } = await start(t, { answers: { 'log --oneline': { code: 0, out: 'f00ba12 Add a tool\n' } } });
  const { body } = await post('/deploy', { dry_run: true });
  assert.equal(body.ok, true);
  assert.deepEqual(body.incoming, ['f00ba12 Add a tool']);
  assert.equal(body.changed, 'nothing');
  assert.ok(!calls.some(line => / pull | up /.test(` ${line} `)), calls.join('\n'));
  assert.ok(calls.includes(`git -C ${DIR} fetch --quiet`));
});

test('a dry run says when the folder has its own changes', async t => {
  const { post } = await start(t, { answers: { 'status --porcelain': { code: 0, out: ' M compose.yaml\n' } } });
  const { body } = await post('/deploy', { dry_run: true });
  assert.equal(body.ok, false);
  assert.match(body.localChanges, /changes of its own/);
});

test('a run pulls, then rebuilds only the fixed project, with nothing taken from the request', async t => {
  const { post, calls } = await start(t);
  const { body } = await post('/deploy', { dry_run: false, dir: '/etc', project: 'sit', command: 'rm -rf /' });
  assert.equal(body.started, true);
  await settle();
  assert.deepEqual(calls.filter(line => !line.includes('rev-parse')), [
    `git -C ${DIR} pull --ff-only --quiet`,
    `docker compose --project-directory ${DIR} -p demo-app up -d --build --remove-orphans`,
  ]);
  const status = (await post('/status')).body;
  assert.equal(status.lastRun.state, 'done');
  assert.equal(status.lastRun.ok, true);
  assert.ok(!JSON.stringify(calls).includes('/etc'));
});

test('a failed pull stops before the restart, and status says where', async t => {
  const { post, calls } = await start(t, { answers: { 'pull --ff-only': { code: 1, out: 'fatal: Not possible to fast-forward' } } });
  await post('/deploy', {});
  await settle();
  assert.ok(!calls.some(line => line.includes(' up ')));
  const { lastRun } = (await post('/status')).body;
  assert.equal(lastRun.state, 'failed');
  assert.equal(lastRun.step, 'git pull');
  assert.match(lastRun.output, /fast-forward/);
});

test('only one run at a time', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const fake = fakeRun();
  const slow = { calls: fake.calls, run: async (command, args, options) =>
    (args.includes('pull') ? gate.then(() => ({ code: 0, out: '' })) : fake.run(command, args, options)) };
  const { post } = await start(t, { fake: slow });
  assert.equal((await post('/deploy', {})).body.started, true);
  await settle();
  const second = (await post('/deploy', {})).body;
  assert.equal(second.started, false);
  assert.equal((await post('/status')).body.lastRun.state, 'running');
  release();
  await settle();
  assert.equal((await post('/status')).body.lastRun.state, 'done');
});

test('settings are checked when it starts', () => {
  assert.throws(() => checkProject('sit'), /own projects/);
  assert.throws(() => checkProject('sit-alex'), /own projects/);
  assert.throws(() => checkProject('Bad Name'), /lowercase/);
  assert.equal(checkProject('demo-app'), 'demo-app');
  assert.throws(() => checkDir('relative/path'), /absolute/);
  assert.throws(() => checkDir('/srv/../etc'), /absolute/);
  assert.throws(() => checkDir('/srv/a b'), /absolute/);
  assert.equal(checkDir('/srv/apps/demo-app/'), '/srv/apps/demo-app');
  assert.equal(projectFromDir('/srv/apps/Demo.App'), 'demo-app');
  assert.throws(() => createDeployer({ dir: DIR, project: 'demo-app', token: 'short', run: async () => ({}) }), /DEPLOY_TOKEN/);
});
