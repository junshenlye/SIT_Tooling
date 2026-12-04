import { chromium } from 'playwright-core';
const mode = process.argv[2];
const options = { channel: 'chrome', headless: true, chromiumSandbox: false, timeout: 20000 };
const limit = (promise, ms) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error('stall')), ms).unref())]);
let stalls = 0, done = 0;
async function once() {
  let handle;
  try {
    if (mode === 'context') { handle = await chromium.launch(options); const c = await limit(handle.newContext(), 8000); await limit(c.newPage(), 8000); }
    else { handle = await chromium.launchPersistentContext('', options); await limit(handle.newPage(), 8000); }
  } catch (e) { stalls++; }
  await limit(Promise.resolve(handle?.close()), 5000).catch(() => {});
  done++;
}
const until = Date.now() + 150000;
await Promise.all([0, 1, 2].map(async () => { while (done < 240 && Date.now() < until) await once(); }));
console.log(mode, 'launches', done, 'stalls', stalls);
process.exit(0);
