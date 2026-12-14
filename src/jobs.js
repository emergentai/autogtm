// Research and writing take a minute or two: longer than many HTTP clients wait.
// A job runs in the background; callers wait a while for it, then poll.
import { id } from './store.js';

export function createJobs({ keep = 200 } = {}) {
  const jobs = new Map();

  function start(kind, fn) {
    const job = { id: id('job'), kind, status: 'running', started_at: Date.now(), finished_at: null, result: null, error: null };
    job.promise = Promise.resolve().then(fn).then(
      (result) => { job.status = 'done'; job.result = result; },
      (e) => { job.status = 'failed'; job.error = e.message || String(e); job.errorStatus = e.status; },
    ).finally(() => { job.finished_at = Date.now(); });
    jobs.set(job.id, job);
    if (jobs.size > keep) jobs.delete(jobs.keys().next().value);
    return job;
  }

  /** Waits up to `ms` for the job; returns its public view either way. */
  async function wait(job, ms) {
    await Promise.race([job.promise, new Promise((r) => setTimeout(r, ms).unref?.())]);
    return view(job);
  }

  const view = (job) => job && ({ id: job.id, kind: job.kind, status: job.status, started_at: job.started_at, finished_at: job.finished_at, result: job.result, error: job.error });

  return { start, wait, get: (jid) => view(jobs.get(jid)), list: () => [...jobs.values()].map(view).reverse() };
}
