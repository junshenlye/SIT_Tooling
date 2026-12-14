// The one thing this tool writes to xSiTe: a forum reply. It is sent once and never retried.
import { XsiteError } from './config.js';

export const replyPath = (root, { moduleId, forumId, topicId }) =>
  `${root}/${moduleId}/discussions/forums/${forumId}/topics/${topicId}/posts/`;

// NOT_SENT and REFUSED mean nothing was posted. UNKNOWN_OUTCOME means it may have been.
export async function sendReply(page, root, draft) {
  const answer = await page.evaluate(async ({ url, body }) => {
    // The token xSiTe's own pages send with changes made through a browser session.
    const token = localStorage.getItem('XSRF.Token');
    if (!token) return { status: -1 };
    try {
      const response = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(60_000),
        headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body });
      const saved = response.ok ? await response.json().catch(() => null) : null;
      return { status: response.status, id: saved?.PostId ?? null };
    } catch {
      return { status: 0 };
    }
  }, {
    url: replyPath(root, draft),
    body: JSON.stringify({ ParentPostId: draft.parent, Subject: draft.subject,
      Message: { Content: draft.text, Type: 'Text' }, IsAnonymous: false }),
  });
  if (answer.status === -1) throw new XsiteError('NOT_SENT', 'xSiTe gave no posting token, so nothing was sent.');
  if (answer.status >= 400 && answer.status < 500) {
    throw new XsiteError('REFUSED', `xSiTe refused the reply (HTTP ${answer.status}). Nothing was posted.`);
  }
  if (answer.status !== 200 && answer.status !== 201) {
    throw new XsiteError('UNKNOWN_OUTCOME', 'The reply may or may not have been posted. Check the forum.');
  }
  return { postId: answer.id };
}
