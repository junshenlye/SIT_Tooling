// A lecture transcript that the owner sends: saved in its module, with a button to take it back.
import { MAX_ADDED, tooLarge, typeOf } from '../core/added.js';
import { XsiteError } from '../core/config.js';

// Gets a file that was sent to the bot. The address holds the bot token, so no error may carry it.
export const fileFrom = ({ telegram, token, fetch = globalThis.fetch }) => async (file_id, limit) => {
  const failed = () => new XsiteError('NO_FILE', 'Telegram did not hand over the file. Send it again.');
  const { file_path } = await telegram('getFile', { file_id }).catch(() => { throw failed(); }) ?? {};
  if (!file_path) throw failed();
  const chunks = [];
  let size = 0;
  try {
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${encodeURI(file_path)}`,
      { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw failed();
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) break;
      chunks.push(chunk);
    }
  } catch {
    throw failed();
  }
  if (size > limit) throw tooLarge();
  return Buffer.concat(chunks);
};

// `buttons`, `keep`, `menu` and `button` are the bot's own. Each action gets the key of what it is about.
export function uploads({ xsite, download, buttons, keep, menu, button, expired }) {
  const about = action => async (chat, key, message) => {
    const entry = buttons.get(key);
    return entry ? action(chat, entry, message) : expired(chat);
  };
  async function add(chat, { document, caption, module }, message) {
    const name = document.file_name;
    await xsite.addfile({}); // Refuses while the experiment is off, before anything is fetched.
    typeOf(name);
    if (document.file_size > MAX_ADDED) throw tooLarge();
    const bytes = await download(document.file_id, MAX_ADDED);
    const done = await xsite.addfile({ name, caption, module, data: bytes.toString('base64') });
    if (done.state === 'ask') {
      return menu(chat, message, `Which module is ${name} for?`, done.modules.map(entry =>
        [button(entry.label.slice(0, 60), `addto|${keep({ document, caption, module: entry.module })}`)]));
    }
    const remove = text => [[button(text, `unadd|${keep({ module: done.module, file: done.file })}`)]];
    const where = `📘 ${done.label}\n${done.file}`;
    if (done.state === 'same') return menu(chat, message, `Already there:\n${where}`, remove('Remove'));
    await menu(chat, message, `Saved. Claude can read it now.\n${where}`, remove('Undo'));
  }
  return {
    document: about(add),
    addto: about(add),
    unadd: about(async (chat, { module, file }, message) => {
      await xsite.dropfile({ module, file });
      await menu(chat, message, `Removed: ${file}`);
    }),
  };
}
