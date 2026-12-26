// Share the worker cap across overlapping sidebar refreshes.
export class BackgroundReads {
  constructor(limit = 2) {
    this.limit = limit;
    this.active = 0;
    this.pending = [];
    this.jobs = new Map();
  }

  run(key, read) {
    if (this.jobs.has(key)) return this.jobs.get(key);
    const result = new Promise((resolve, reject) => {
      this.pending.push({ key, read, resolve, reject });
    });
    this.jobs.set(key, result);
    this.drain();
    return result;
  }

  drain() {
    while (this.active < this.limit && this.pending.length) {
      const job = this.pending.shift();
      this.active += 1;
      Promise.resolve().then(job.read).then(job.resolve, job.reject).finally(() => {
        this.active -= 1;
        this.jobs.delete(job.key);
        this.drain();
      });
    }
  }
}
