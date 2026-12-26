// @ts-check

const FRESH_MS = 10_000;
const LIMIT = 6;

/** Reads started before they are needed. Each is used once, and only while it is recent. */
export class Prefetch {
  constructor(now = () => performance.now()) {
    this.now = now;
    this.reads = new Map();
  }

  start(key, read) {
    const known = this.reads.get(key);
    if (known && this.now() - known.at < FRESH_MS) return;
    this.reads.delete(key);
    const promise = read();
    // A failed read must not surface as an error, or be used later.
    promise.catch(() => { if (this.reads.get(key)?.promise === promise) this.reads.delete(key); });
    this.reads.set(key, { promise, at: this.now() });
    if (this.reads.size > LIMIT) this.reads.delete(this.reads.keys().next().value);
  }

  take(key) {
    const known = this.reads.get(key);
    this.reads.delete(key);
    return known && this.now() - known.at < FRESH_MS ? known.promise : null;
  }

  drop(key) { this.reads.delete(key); }

  clear() { this.reads.clear(); }
}
