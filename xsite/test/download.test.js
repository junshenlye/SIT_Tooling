import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileName, saveFiles, wanted } from '../core/download.js';

let directory;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'sit-download-')); });
after(() => rm(directory, { recursive: true, force: true }));

const item = { id: 1, title: 'Lab 1', type: 'pdf', modified: 'a' };
const answer = text => async () => ({ status: 200, bytes: Buffer.from(text) });

test('takes documents and code, not video or things that are not files', () => {
  assert.deepEqual(['pdf', 'pptx', 'html', 'py', 'mp4', 'Link', 'ContentService', 'SCORM_1_2']
    .filter(type => wanted({ type })), ['pdf', 'pptx', 'html', 'py']);
});

test('a name from the server cannot leave the folder or be hidden', () => {
  assert.equal(fileName('attachment; filename="../../.zshrc"', item), 'zshrc');
  assert.equal(fileName(null, { ...item, title: 'a/b' }), 'a b.pdf');
  assert.ok(fileName(`attachment; filename="${'x'.repeat(400)}.pdf"`, item).length < 130);
});

test('an updated file is saved beside the old one, which is left alone', async () => {
  const folder = join(directory, 'update');
  await saveFiles(folder, [item], answer('one'));
  await writeFile(join(folder, 'Lab 1.pdf'), 'my notes');
  const result = await saveFiles(folder, [{ ...item, modified: 'b' }], answer('two'));
  assert.equal(result.added, 1);
  assert.equal(await readFile(join(folder, 'Lab 1.pdf'), 'utf8'), 'my notes');
  assert.equal(await readFile(join(folder, 'Lab 1 (2).pdf'), 'utf8'), 'two');
});

test('failed and oversized files are reported and tried again next time', async () => {
  const folder = join(directory, 'failed');
  const items = [item, { ...item, id: 2, title: 'Big' }];
  const result = await saveFiles(folder, items,
    async file => file.id === 1 ? { status: 403 } : { status: 200, tooBig: true });
  assert.deepEqual([result.failed, result.large], [['Lab 1'], ['Big']]);
  assert.deepEqual(await readdir(folder), []);
  assert.equal((await saveFiles(folder, items, answer('ok'))).added, 2);
});

test('an error page is never saved as the file, whatever it holds', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sit-error-'));
  const items = [{ id: 1, title: 'Notes', type: 'pdf', modified: 'a' }];
  for (const answer of [{ status: 500, bytes: Buffer.from('<h1>Sorry</h1>') }, { status: 200 }]) {
    assert.deepEqual((await saveFiles(folder, items, async () => answer)).failed, ['Notes']);
    assert.deepEqual((await readdir(folder)).filter(name => !name.startsWith('.')), []);
  }
  await rm(folder, { recursive: true });
});
