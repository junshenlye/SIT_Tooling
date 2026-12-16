import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { SignJWT, generateKeyPair } from 'jose';
import { accessVerifier } from '../auth.js';

const { publicKey, privateKey } = await generateKeyPair('RS256');
const issuer = 'https://team.example';
async function request(claims, audience = 'mine') {
  const token = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(issuer)
    .setAudience(audience).setExpirationTime('5m').sign(privateKey);
  return { headers: { 'cf-access-jwt-assertion': token } };
}
const verifier = ownerEmail => accessVerifier({ teamDomain: issuer, audience: 'mine', ownerEmail, keys: async () => publicKey });

test('with an owner set, only that email gets in', async t => {
  t.mock.method(console, 'error', () => {});
  const verify = verifier(' Me@Example.com ');
  assert.equal(await verify(await request({ email: 'me@example.com' })), true);
  assert.equal(await verify(await request({ email: 'friend@example.com' })), false);
  assert.equal(await verify(await request({})), false);
  assert.equal(await verify(await request({ email: ['me@example.com'] })), false);
});

test('the right email does not make up for the wrong app', async () => {
  assert.equal(await verifier('me@example.com')(await request({ email: 'me@example.com' }, 'theirs')), false);
});

test('with no owner set, the Access rule alone decides', async () => {
  assert.equal(await verifier('')(await request({ email: 'anyone@example.com' })), true);
});

test('the hub does not start without an owner', () => {
  for (const OWNER_EMAIL of ['', '   ']) {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
      env: { TEAM_DOMAIN: issuer, ACCESS_AUD: 'mine', OWNER_EMAIL }, encoding: 'utf8', timeout: 10_000 });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /OWNER_EMAIL must be set/);
  }
});
