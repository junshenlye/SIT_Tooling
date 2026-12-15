// What a sync leaves on disk: one folder per module, with data.json, forums.json and files/.
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { line, write } from './text.js';

// A module keeps its folder when it is renamed: the folder name ends in its id.
export async function folderFor(root, module) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const names = await readdir(root);
  const slug = line(module.name).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60);
  return join(root, names.find(name => name.endsWith(`_${module.id}`)) ?? `${slug}_${module.id}`);
}

// A section that could not be read keeps its last good items, so a bad day does not empty a module.
export function carry(module, previous) {
  for (const [name, section] of Object.entries(module.sections)) {
    const before = previous?.sections?.[name];
    if (section.state === 'failed' && ['ok', 'stale'].includes(before?.state)) {
      module.sections[name] = { state: 'stale', items: before.items };
    }
  }
  return module;
}

export async function writeModule(folder, module, now = Date.now()) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const previous = await readFile(join(folder, 'data.json'), 'utf8').then(JSON.parse, () => null);
  const data = { taken: now, ...carry(module, previous) };
  await write(join(folder, 'data.json'), JSON.stringify(data));
  return data;
}
