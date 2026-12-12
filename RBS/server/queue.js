import { RbsError } from '../shared/config.js';

// RBS gets one request at a time. This is the only lock, and only the server holds it.
export function createQueue({ limit = 10 } = {}) {
  let tail = Promise.resolve();
  let size = 0;
  return {
    get size() { return size; },
    run(job) {
      if (size >= limit) return Promise.reject(new RbsError('BUSY', 'Too many requests are waiting. Try again shortly.'));
      size++;
      const result = tail.then(job).finally(() => { size--; });
      tail = result.catch(() => {});
      return result;
    },
  };
}
