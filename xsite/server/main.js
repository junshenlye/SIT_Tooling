#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createAutoSignIn } from '../core/autosignin.js';
import { DATA_DIR } from '../core/config.js';
import { createHttpServer } from './http.js';
import { createService } from './service.js';

async function ownerToken() {
  const file = join(DATA_DIR, 'owner-token');
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await writeFile(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  return (await readFile(file, 'utf8')).trim();
}

try {
  const onWedged = () => {
    console.error('A browser job would not stop. Exiting so the server can restart clean.');
    setTimeout(() => process.exit(1), 500);
  };
  const server = createHttpServer({ service: createService({ auto: createAutoSignIn(), onWedged, catchUp: true }), token: process.env.XSITE_TOKEN,
    ownerToken: await ownerToken() });
  const host = process.env.XSITE_HOST || '127.0.0.1';
  const port = Number(process.env.XSITE_PORT || 8788);
  server.on('error', error => {
    console.error(error.message);
    process.exit(1);
  });
  server.listen(port, host, () => console.error(`xSiTe server on ${host}:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
} catch (error) {
  console.error(`${error.code ?? 'ERROR'}: ${error.message}`);
  process.exitCode = 1;
}
