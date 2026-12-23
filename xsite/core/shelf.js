// The files kept close at hand: ones saved on purpose, and ones opened lately, and the owner's favourite modules. One small file beside the modules.
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { XsiteError } from './config.js';
import { write } from './text.js';

const RECENT = 15;

export function createShelf(root, now = Date.now) {
  const file = join(root, '.shelf.json');
  const load = async () => {
    try {
      const { saved = [], recent = [], favourites = [] } = JSON.parse(await readFile(file, 'utf8'));
      return { saved, recent, favourites };
    } catch (error) {
      if (error.code === 'ENOENT') return { saved: [], recent: [], favourites: [] };
      // Not treated as empty: that would let the cleanup delete files that were saved on purpose.
      throw new XsiteError('BAD_SHELF', 'The list of saved files cannot be read.');
    }
  };
  // Changes are made one at a time, so two cannot overwrite each other.
  let queue = Promise.resolve();
  const change = edit => {
    const result = queue.then(async () => {
      const shelf = await load();
      edit(shelf);
      await write(file, JSON.stringify(shelf));
    });
    queue = result.catch(() => {});
    return result;
  };
  const other = (folder, name) => entry => entry.folder !== basename(folder) || entry.name !== name;
  const entry = (folder, name) => ({ folder: basename(folder), name, at: now() });

  return {
    load,
    save: (folder, name) => change(shelf => {
      shelf.saved = [entry(folder, name), ...shelf.saved.filter(other(folder, name))];
    }),
    remove: (folder, name) => change(shelf => {
      shelf.saved = shelf.saved.filter(other(folder, name));
    }),
    favourite: (folder, on) => change(shelf => {
      shelf.favourites = [...shelf.favourites.filter(name => name !== basename(folder)), ...(on ? [basename(folder)] : [])];
    }),
    opened: (folder, name) => change(shelf => {
      shelf.recent = [entry(folder, name), ...shelf.recent.filter(other(folder, name))].slice(0, RECENT);
    }),
    savedIn: async folder => new Set((await load()).saved
      .filter(found => found.folder === basename(folder)).map(found => found.name)),
  };
}
