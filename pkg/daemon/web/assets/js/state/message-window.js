export const MESSAGE_CACHE_LIMIT = 1000;

// Cursor checkpoints are server-issued and refer to the oldest entry of a page.
// Retaining that entry lets an evicted prefix be loaded again without a gap.
export function messageWindow(messages, checkpoints, { anchor = null, preferOlder = false } = {}) {
  const positions = new Map(messages.map((message, index) => [message.id, index]));
  const byID = new Map();
  for (const point of checkpoints) if (positions.has(point.id)) byID.set(point.id, point);
  const usable = [...byID.values()];
  const excess = messages.length - MESSAGE_CACHE_LIMIT;
  let droppedOlder = false;
  let droppedNewer = false;
  if (excess > 0) {
    const anchorIndex = positions.get(anchor) ?? messages.length - 1;
    const candidates = usable.filter((point) => point.cursor && positions.get(point.id) >= excess &&
      positions.get(point.id) <= anchorIndex).sort((a, b) => positions.get(a.id) - positions.get(b.id));
    if (!preferOlder && candidates.length) {
      messages = messages.slice(positions.get(candidates[0].id));
      droppedOlder = true;
    } else {
      messages = messages.slice(0, MESSAGE_CACHE_LIMIT);
      droppedNewer = true;
    }
  }
  const ids = new Set(messages.map((message) => message.id));
  return { messages, checkpoints: usable.filter((point) => ids.has(point.id)), droppedOlder, droppedNewer };
}

export function messageCheckpoint(messages, cursor) {
  return messages.length ? [{ id: messages[0].id, cursor }] : [];
}
