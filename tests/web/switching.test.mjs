import assert from "node:assert/strict";
import test from "node:test";
import { Prefetch } from "../../pkg/daemon/web/assets/js/state/prefetch.js";
import { timelineOffsets } from "../../pkg/daemon/web/assets/js/session/virtual-timeline.js";
import { formatClock, formatDateTime } from "../../pkg/daemon/web/assets/js/lib/duration.js";

test("a prefetched read is used once, while it is recent", async () => {
  let now = 0, reads = 0;
  const cache = new Prefetch(() => now);
  const read = async () => ++reads;
  cache.start("a", read);
  cache.start("a", read);
  assert.equal(reads, 1);
  assert.equal(await cache.take("a"), 1);
  assert.equal(cache.take("a"), null);
  cache.start("a", read);
  now = 10_000;
  assert.equal(cache.take("a"), null);
  cache.start("b", read);
  cache.drop("b");
  assert.equal(cache.take("b"), null);
});

test("a failed prefetch is forgotten and the oldest reads make room", async () => {
  const cache = new Prefetch(() => 0);
  cache.start("bad", async () => { throw new Error("offline"); });
  await new Promise((done) => setImmediate(done));
  assert.equal(cache.take("bad"), null);
  for (let i = 0; i < 8; i++) cache.start(`s${i}`, async () => i);
  assert.equal(cache.take("s0"), null);
  assert.equal(await cache.take("s7"), 7);
});

test("unmeasured rows are guessed from their text and measured rows win", () => {
  const message = (text) => ({ kind: "message", key: text.slice(0, 5), message: { content: [{ type: "text", text }] } });
  const long = message("x\n".repeat(50)), short = message("hello"), tool = { kind: "tool", key: "tool" };
  const [, a, b, c] = timelineOffsets([long, short, tool], new Map());
  assert.ok(a > 900 && b - a < 60 && c - b === 23);
  assert.equal(timelineOffsets([long], new Map([[long.key, 777]]))[1], 777);
});

test("times that cannot be read show nothing", () => {
  for (const value of [null, "", "never"]) assert.equal(formatClock(value) + formatDateTime(value), "");
  assert.match(formatClock("2026-12-26T10:05:00Z"), /05/);
});
