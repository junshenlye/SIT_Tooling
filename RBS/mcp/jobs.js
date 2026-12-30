// Work that may outlast one tool call. It is held in memory and is not tied to the request that started it,
// so a dropped connection never stops a change halfway.
import { randomUUID } from 'node:crypto';
import { RbsError } from '../shared/config.js';

export function createJobs({ waitMs = 45_000, keepMs = 60 * 60_000, now = Date.now } = {}) {
  const jobs = new Map(); // job id -> job, oldest first.
  const running = job => job.ended === undefined;
  function forget() {
    for (const job of jobs.values()) if (!running(job) && now() - job.ended >= keepMs) jobs.delete(job.id);
  }

  function start(work, { type, key } = {}) {
    forget();
    const job = { id: randomUUID().slice(0, 8), type, key, done: 0, total: 0, stop: new AbortController() };
    const progress = (done, total) => Object.assign(job, { done, total });
    jobs.set(job.id, job);
    job.promise = (async () => work({ progress, stop: job.stop.signal }))()
      .finally(() => { job.ended = now(); });
    // A change that threw sent nothing, so the same call, corrected, may be made again.
    job.promise.catch(() => { job.key = undefined; });
    return job;
  }

  // `book` or `cancel`, one at a time. A cancel first stops a running booking and waits for it.
  function change(type, key, work) {
    forget();
    // A repeated booking is the same job even when it has finished; a cancel only while it is running.
    const same = [...jobs.values()].find(job => job.key === key && (type === 'book' || running(job)));
    if (same) return same;
    const busy = [...jobs.values()].findLast(job => job.type && running(job));
    if (busy && !(type === 'cancel' && busy.type === 'book')) {
      throw Object.assign(new RbsError('PLAN_RUNNING',
        'A booking or cancellation is still running. Use rbs_wait with its job_id, then try again.'), { job_id: busy.id });
    }
    busy?.stop.abort();
    return start(async options => {
      const stopped = busy && { job_id: busy.id, ...await busy.promise };
      return { ...await work(options), ...(stopped && { stopped }) };
    }, { type, key });
  }

  function get(id) {
    forget();
    const job = jobs.get(id);
    if (!job) {
      throw new RbsError('JOB_UNKNOWN',
        'The service restarted or this is old. Check rbs_list_bookings before preparing again.');
    }
    return job;
  }

  // The job's result, or where it has got to.
  async function wait(job) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs); });
    try {
      const finished = await Promise.race([job.promise.then(value => ({ value })), late]);
      return finished ? finished.value : { status: 'running', job_id: job.id, done: job.done, total: job.total };
    } finally {
      clearTimeout(timer);
    }
  }

  return { start, change, get, wait };
}
