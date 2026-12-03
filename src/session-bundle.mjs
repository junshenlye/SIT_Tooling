import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { bookingPath, portal, profile, TaskError } from './config.mjs';

const lifetime = 24 * 60 * 60 * 1000;
const names = new Set(['.AspNet.Cookies', 'ASP.NET_SessionId', '__RequestVerificationToken', 'AWSALB', 'AWSALBCORS']);
const profileId = createHash('sha256').update(profile).digest('hex');
const scope = 'sit-tooling:rbs:v1:' + profileId;
const localDir = join(homedir(), '.local', 'share', 'sit-tooling', 'bundles', profileId);

function allowed(cookie) {
  return cookie?.domain?.replace(/^\./, '') === portal.hostname &&
    (names.has(cookie.name) || /^\.AspNet\.CookiesC\d+$/.test(cookie.name)) &&
    typeof cookie.value === 'string' && !cookie.partitionKey;
}

export function sessionBundleStore({ directory = localDir, now = Date.now,
  keyDirectory = join(homedir(), '.config', 'sit-tooling', 'keys') } = {}) {
  const keyFile = join(keyDirectory, profileId + '.key');
  const file = join(directory, 'rbs.enc');

  // Publish a complete key once, including when two processes initialize at once.
  async function keyForSave() {
    try { return await readFile(keyFile); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await mkdir(keyDirectory, { recursive: true, mode: 0o700 });
    const temp = join(keyDirectory, randomUUID());
    try {
      await writeFile(temp, randomBytes(32), { flag: 'wx', mode: 0o600 });
      try { await link(temp, keyFile); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    } finally { await rm(temp, { force: true }); }
    return readFile(keyFile);
  }

  async function load() {
    let bytes, key;
    try {
      bytes = await readFile(file);
      key = await readFile(keyFile);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new TaskError('SESSION_STORE_UNAVAILABLE', 'The local RBS session bundle could not be read.');
    }
    try {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(scope));
      cipher.setAuthTag(bytes.subarray(12, 28));
      const data = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]));
      if (!Number.isSafeInteger(data.expiresAt) || data.expiresAt <= now() ||
          !Array.isArray(data.cookies) || !data.cookies.length || !data.cookies.every(allowed)) return null;
      return data;
    } catch { return null; }
  }

  async function save(context, expiresAt) {
    const cookies = (await context.cookies([new URL(bookingPath, portal).href])).filter(allowed)
      .map(cookie => ({ ...cookie, domain: portal.hostname }));
    if (!cookies.some(cookie => cookie.name === '.AspNet.Cookies')) throw new TaskError('SESSION_NOT_SAVED', 'The verified RBS page had no supported RBS session cookies.');
    const deadline = expiresAt > now() ? expiresAt : now() + lifetime;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', await keyForSave(), nonce);
      cipher.setAAD(Buffer.from(scope));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ expiresAt: deadline, cookies })), cipher.final()]);
      const temp = join(directory, randomUUID());
      try {
        await writeFile(temp, Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]), { flag: 'wx', mode: 0o600 });
        await rename(temp, file);
      } finally { await rm(temp, { force: true }); }
    } catch { throw new TaskError('SESSION_STORE_UNAVAILABLE', 'The local RBS session bundle could not be saved.'); }
    return deadline;
  }

  return { load, save };
}
