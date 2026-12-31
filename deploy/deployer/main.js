#!/usr/bin/env node
// Started by compose.yaml (profile "deploy") only when DEPLOY_DIR is filled in secrets/deploy.env.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { checkDir, createDeployer, projectFromDir } from './deployer.js';

const KEY = '/data/deployer/deploy-key';
const env = { PATH: process.env.PATH, HOME: '/tmp', GIT_TERMINAL_PROMPT: '0', DOCKER_HOST: process.env.DOCKER_HOST ?? '' };
if (!env.DOCKER_HOST) delete env.DOCKER_HOST;
// A read-only deploy key for a private repository, if you put one there. Nothing else is read from that folder.
if (existsSync(KEY)) {
  env.GIT_SSH_COMMAND = `ssh -i ${KEY} -o IdentitiesOnly=yes -o BatchMode=yes ` +
    '-o UserKnownHostsFile=/data/deployer/known_hosts -o StrictHostKeyChecking=accept-new';
}

// Fixed program and arguments, no shell. Output is kept, a slow step is stopped.
const run = (command, args, { cwd, timeoutMs }) => new Promise(resolve => {
  let out = '';
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => { out += `\nStopped after ${timeoutMs / 1000} s.`; child.kill('SIGTERM'); }, timeoutMs);
  child.stdout.on('data', data => { out = (out + data).slice(-20_000); });
  child.stderr.on('data', data => { out = (out + data).slice(-20_000); });
  child.on('error', error => { clearTimeout(timer); resolve({ code: 127, out: error.message }); });
  child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, out }); });
});

try {
  const dir = checkDir(process.env.DEPLOY_DIR);
  const project = process.env.DEPLOY_PROJECT?.trim() || projectFromDir(dir);
  createDeployer({ dir, project, token: process.env.DEPLOY_TOKEN?.trim(), run })
    .listen(8095, '0.0.0.0', () => console.error(`Deployer ready for ${project}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
