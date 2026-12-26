// Leave HTTP/1 connection slots for the event stream and lazy-loaded modules.
export class ReadQueue {
  constructor(limit = 4, backgroundLimit = 2) {
    this.limit = limit;
    this.backgroundLimit = backgroundLimit;
    this.active = 0;
    this.backgroundActive = 0;
    this.pending = [];
    this.jobs = new Set();
  }

  run(path, read, { priority = "high", signal } = {}) {
    if (signal?.aborted) return Promise.reject(aborted());
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const job = { path, read, priority, controller, resolve, reject, started: false, cleanup: () => {} };
      const cancel = () => {
        controller.abort();
        if (job.started) return;
        this.pending = this.pending.filter((candidate) => candidate !== job);
        this.jobs.delete(job);
        job.cleanup();
        reject(aborted());
      };
      job.cancel = cancel;
      signal?.addEventListener("abort", cancel, { once: true });
      job.cleanup = () => signal?.removeEventListener("abort", cancel);
      this.jobs.add(job);
      this.pending.push(job);
      this.drain();
    });
  }

  cancel(matches = () => true) {
    for (const job of this.jobs) if (matches(job.path)) job.cancel();
  }

  drain() {
    while (this.active < this.limit) {
      let index = this.pending.findIndex((job) => job.priority !== "low");
      if (index < 0 && this.backgroundActive < this.backgroundLimit) index = 0;
      if (index < 0 || !this.pending.length) return;
      const [job] = this.pending.splice(index, 1);
      job.started = true;
      this.active += 1;
      if (job.priority === "low") this.backgroundActive += 1;
      Promise.resolve().then(() => {
        if (job.controller.signal.aborted) throw aborted();
        return job.read(job.controller.signal);
      }).then(job.resolve, job.reject).finally(() => {
        this.active -= 1;
        if (job.priority === "low") this.backgroundActive -= 1;
        this.jobs.delete(job);
        job.cleanup();
        this.drain();
      });
    }
  }
}

function aborted() {
  return new DOMException("Read cancelled", "AbortError");
}
