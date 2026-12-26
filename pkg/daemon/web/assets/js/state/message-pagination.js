const RECOVERABLE_CURSOR_CODES = new Set([
  "invalid_cursor",
  "invalid_cursor_anchor",
  "cursor_query_mismatch",
]);

const MAX_DUPLICATE_PAGES = 16;

// A burst can exceed the recent tail. Read at most one extra page to find an
// overlap; otherwise replace the window instead of joining disconnected ranges.
export async function completeMessageWindow({ response, messages = [], fetchPage, fetchLatest, owns }) {
  const known = new Set(messages.map((message) => message.id));
  let data = [...response.data];
  let cursor = response.cursor?.next || null;
  const checkpoints = data.length ? [{ id: data.at(-1).id, cursor }] : [];
  let overlap = data.some((message) => known.has(message.id));
  if (known.size && !overlap && cursor) {
    try {
      const older = await fetchPage(cursor);
      if (!owns()) return null;
      data.push(...older.data);
      overlap = older.data.some((message) => known.has(message.id));
      cursor = older.cursor?.next || null;
      if (older.data.length) checkpoints.push({ id: older.data.at(-1).id, cursor });
    } catch (error) {
      if (!fetchLatest || !RECOVERABLE_CURSOR_CODES.has(error?.code)) throw error;
      const fresh = await fetchLatest();
      if (!owns()) return null;
      response = fresh;
      data = [...fresh.data];
      cursor = fresh.cursor?.next || null;
      checkpoints.length = 0;
      if (data.length) checkpoints.push({ id: data.at(-1).id, cursor });
      overlap = data.some((message) => known.has(message.id));
    }
  }
  return { ...response, data, cursor: { ...response.cursor, next: cursor }, checkpoints,
    replaceHistory: Boolean(known.size && !overlap) };
}

export async function fetchOlderMessagePage({ cursor, messages, fetchPage, fetchLatest, owns = () => true }) {
  let currentCursor = cursor;
  let knownMessages = messages || [];
  let replacementMessages = null;
  let replacementSnapshotSeq = 0;
  let recoveredCursor = false;
  let duplicatePages = 0;

  while (currentCursor) {
    let response;
    try {
      response = await fetchPage(currentCursor);
    } catch (error) {
      if (!recoveredCursor && RECOVERABLE_CURSOR_CODES.has(error?.code)) {
        const fresh = await fetchLatest();
        if (!owns()) return null;
        replacementMessages = [...(fresh.data || [])].reverse();
        replacementSnapshotSeq = fresh.snapshotSeq || 0;
        knownMessages = replacementMessages;
        currentCursor = fresh.cursor?.next || null;
        recoveredCursor = true;
        continue;
      }
      throw error;
    }
    if (!owns()) return null;
    const nextCursor = response.cursor?.next || null;
    const knownIDs = new Set(knownMessages.map((message) => message?.id).filter(Boolean));
    const olderMessages = [...(response.data || [])]
      .reverse()
      .filter((message) => message?.id && !knownIDs.has(message.id));

    if (olderMessages.length || !nextCursor) {
      return { olderMessages, nextCursor, replacementMessages, replacementSnapshotSeq, recoveredCursor, duplicatePages };
    }
    if (nextCursor === currentCursor || duplicatePages >= MAX_DUPLICATE_PAGES) {
      throw new Error("Older-message pagination did not advance.");
    }
    duplicatePages += 1;
    currentCursor = nextCursor;
  }
  return { olderMessages: [], nextCursor: null, replacementMessages, replacementSnapshotSeq, recoveredCursor, duplicatePages };
}
