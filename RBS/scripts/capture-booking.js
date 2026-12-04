#!/usr/bin/env node
// Records which requests RBS makes while YOU book a room by hand, so booking can be built.
// Only rbs.singaporetech.edu.sg is recorded, never the sign-in site. Values are masked.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, ORIGIN } from '../core/config.js';
import { redactBody } from './redact.js';

// Any answer, even a wrong-token one, means a server is running.
const serverUp = await fetch('http://127.0.0.1:8787/v1/health', { method: 'POST', signal: AbortSignal.timeout(3000) })
  .then(() => true, () => false);
if (serverUp) {
  console.error('Stop the RBS server first: RBS should not be used from two places at once.');
  process.exit(1);
}

const { chromium } = await import('playwright-core');
const context = await chromium.launchPersistentContext('', { channel: 'chrome', headless: false, viewport: null });
const records = [];
const file = join(DATA_DIR, 'booking-capture.json');
const save = async () => {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(records, null, 2), { mode: 0o600 });
};

context.on('response', async response => {
  const request = response.request();
  const url = new URL(request.url());
  if (url.origin !== ORIGIN || !['document', 'xhr', 'fetch'].includes(request.resourceType())) return;
  const record = { method: request.method(), path: url.pathname, query: [...url.searchParams.keys()],
    sent: redactBody(request.postData() ?? '', request.headers()['content-type']), status: response.status() };
  records.push(record);
  if (request.method() !== 'GET' && (response.headers()['content-type'] ?? '').includes('json')) {
    record.received = redactBody(await response.text().catch(() => ''), 'json');
  }
  await save();
});
context.on('close', async () => {
  await save();
  console.log(`Saved ${records.length} requests to ${file}\nRead it before sharing it.`);
  process.exit(0);
});

await (context.pages()[0] ?? await context.newPage()).goto(ORIGIN).catch(() => {});
console.log('Sign in, make ONE real booking, cancel it if you do not need it, then close Chrome.');
