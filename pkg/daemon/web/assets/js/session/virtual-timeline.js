import { useLayoutEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";

const BUFFER = 300;
const MINIMUM_ROWS = 24;

const estimates = new WeakMap();

/** A guess from the text until the row is measured. A low guess draws many rows for nothing. */
function estimatedHeight(item) {
  const message = item.message;
  if (item.kind === "tool" || !message) return item.kind === "tool" ? 23 : 80;
  let height = estimates.get(message);
  if (height === undefined) {
    height = 23 * (message.toolCalls?.length || 0);
    for (const part of message.content || []) {
      if (part.type === "image") height += 120;
      if (part.type !== "text" || !part.text) continue;
      // About 100 characters fit in a line. Blank lines are the gaps between paragraphs.
      for (let from = 0; from <= part.text.length;) {
        const next = part.text.indexOf("\n", from);
        const end = next < 0 ? part.text.length : next;
        height += end > from ? 23 * Math.ceil((end - from) / 100) : 10;
        from = end + 1;
      }
    }
    height = Math.max(23, height);
    estimates.set(message, height);
  }
  return height;
}

export function timelineOffsets(items, heights) {
  const offsets = [0];
  for (const item of items) offsets.push(offsets[offsets.length - 1] + (heights.get(item.key) || estimatedHeight(item)));
  return offsets;
}

function indexAt(offsets, position) {
  let low = 0, high = offsets.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2);
    if (offsets[middle] <= position) low = middle;
    else high = middle - 1;
  }
  return Math.min(low, offsets.length - 2);
}

export function timelineRange(offsets, top, height, buffer = BUFFER) {
  if (offsets.length <= 1) return [0, 0];
  return [indexAt(offsets, Math.max(0, top - buffer)), Math.min(offsets.length - 1, indexAt(offsets, top + height + buffer) + 1)];
}

export function useVirtualTimeline({ sessionID, items, viewport, followingRef, savedMessageIDs, hasNewerMessages, onAnchor }) {
  const list = useRef(null);
  const cache = useRef({ sessionID, heights: new Map(), anchor: null, restoring: null, width: 0 });
  const [, invalidate] = useState(0);
  const [windowState, setWindowState] = useState({ top: Infinity, height: 800, focused: null });
  if (cache.current.sessionID !== sessionID) {
    cache.current = { sessionID, heights: new Map(), anchor: null, restoring: null, width: 0 };
  }
  const virtual = items.length > MINIMUM_ROWS;
  const offsets = useMemo(() => timelineOffsets(items, cache.current.heights), [items, cache.current.heights]);
  const indexByKey = useMemo(() => new Map(items.map((item, index) => [item.key, index])), [items]);
  const total = offsets[offsets.length - 1];
  const anchor = cache.current.anchor;
  function anchorIndex() {
    if (!anchor) return null;
    // The history marker reappears above each page. Follow the old message below it.
    let index = anchor.oldItems[anchor.index]?.kind === "partial" && anchor.oldItems !== items
      ? null : indexByKey.get(anchor.key);
    for (let i = anchor.index + 1; i < anchor.oldItems.length && index == null; i += 1) index = indexByKey.get(anchor.oldItems[i].key);
    return index;
  }
  const changedAnchorIndex = anchor && anchor.oldItems !== items && (!followingRef.current || hasNewerMessages) ? anchorIndex() : null;
  const top = changedAnchorIndex != null ? Math.max(0, offsets[changedAnchorIndex] - anchor.offset)
    : Number.isFinite(windowState.top) ? windowState.top : Math.max(0, total - windowState.height);
  const [start, end] = virtual ? timelineRange(offsets, top, windowState.height) : [0, items.length];
  const indices = [];
  const focused = indexByKey.get(windowState.focused);
  if (focused != null && focused < start) indices.push(focused);
  for (let i = start; i < end; i += 1) indices.push(i);
  if (focused != null && focused >= end) indices.push(focused);
  const restoringKey = cache.current.restoring;
  const restoringIndex = indexByKey.get(restoringKey);
  // An offset inside a tall row can exceed its estimated height and the buffer.
  // Mount that row until measured, or restoration would select a later row.
  if (restoringIndex != null && !indices.includes(restoringIndex)) {
    indices.push(restoringIndex);
    indices.sort((left, right) => left - right);
  }

  function listTop(node) {
    return list.current ? list.current.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop : 0;
  }

  function sync() {
    const node = viewport.current;
    if (!node || !list.current) return;
    const relative = Math.max(0, node.scrollTop - listTop(node));
    if (cache.current.restoring && !cache.current.heights.has(cache.current.restoring)) {
      setWindowState((old) => old.top === relative && old.height === node.clientHeight ? old : { ...old, top: relative, height: node.clientHeight });
      return;
    }
    cache.current.restoring = null;
    let first = indexAt(offsets, relative);
    let anchorOffset = offsets[first] + listTop(node) - node.scrollTop;
    const bounds = node.getBoundingClientRect();
    const visible = [...list.current.querySelectorAll(".timeline-entry[data-timeline-key]")]
      .find((row) => row.dataset.timelineKey !== "history:partial" &&
        row.getBoundingClientRect().bottom > bounds.top && row.getBoundingClientRect().top < bounds.bottom);
    if (visible) {
      first = indexByKey.get(visible.dataset.timelineKey) ?? first;
      anchorOffset = visible.getBoundingClientRect().top - node.getBoundingClientRect().top;
    }
    const item = items[first];
    if (item) {
      cache.current.anchor = { key: item.key, offset: anchorOffset, oldItems: items, index: first };
      for (let i = first; i < items.length; i += 1) {
        const id = items[i].sourceMessageID || items[i].message?.id;
        if (savedMessageIDs.has(id)) {
          onAnchor?.(id);
          break;
        }
      }
    }
    setWindowState((old) => old.top === relative && old.height === node.clientHeight ? old : { ...old, top: relative, height: node.clientHeight });
  }

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || !list.current) return;
    if ([...cache.current.heights.keys()].some((key) => !indexByKey.has(key))) {
      cache.current.heights = new Map([...cache.current.heights].filter(([key]) => indexByKey.has(key)));
      invalidate((value) => value + 1);
    }
    if (anchor && (!followingRef.current || hasNewerMessages)) {
      const index = anchorIndex();
      if (index != null) {
        if (virtual) node.scrollTop = listTop(node) + offsets[index] - anchor.offset;
        else {
          const row = [...list.current.querySelectorAll(".timeline-entry[data-timeline-key]")]
            .find((entry) => entry.dataset.timelineKey === items[index].key);
          if (row) node.scrollTop += row.getBoundingClientRect().top - node.getBoundingClientRect().top - anchor.offset;
        }
      }
    }
    if (virtual && followingRef.current && !hasNewerMessages && anchor) node.scrollTop = node.scrollHeight;
    sync();
  }, [sessionID, items, offsets, virtual, hasNewerMessages]);

  useLayoutEffect(() => {
    const node = viewport.current;
    const container = list.current;
    if (!node || !container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      let resizedViewport = false;
      const heights = new Map(cache.current.heights);
      for (const entry of entries) {
        if (entry.target === node) {
          resizedViewport = true;
          const width = entry.contentRect.width;
          if (cache.current.width && Math.abs(cache.current.width - width) > 1) {
            heights.clear();
            changed = true;
          }
          cache.current.width = width;
          continue;
        }
        const key = entry.target.dataset.timelineKey;
        const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
        if (key && height > 0 && Math.abs((heights.get(key) || 0) - height) > 0.5) {
          heights.set(key, height);
          changed = true;
        }
      }
      if (changed) {
        cache.current.heights = heights;
        invalidate((value) => value + 1);
      }
      if (resizedViewport) sync();
    });
    observer.observe(node);
    for (const row of container.querySelectorAll(".timeline-virtual-row[data-timeline-key]")) observer.observe(row, { box: "border-box" });
    return () => observer.disconnect();
  }, [sessionID, virtual, start, end, windowState.focused, restoringKey, items]);

  function focus(event) {
    const key = event.target.closest("[data-timeline-key]")?.dataset.timelineKey || null;
    setWindowState((old) => old.focused === key ? old : { ...old, focused: key });
  }

  function blur(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) setWindowState((old) => ({ ...old, focused: null }));
  }

  function currentAnchor() {
    const value = cache.current.anchor;
    return value ? { key: value.key, offset: value.offset } : null;
  }

  function restoreAnchor(value) {
    const node = viewport.current;
    const index = value && indexByKey.get(value.key);
    if (!node || !list.current || index == null) return false;
    cache.current.anchor = { key: value.key, offset: value.offset, oldItems: items, index };
    cache.current.restoring = value.key;
    const relative = offsets[index] - value.offset;
    if (virtual) node.scrollTop = listTop(node) + relative;
    else {
      const row = [...list.current.querySelectorAll(".timeline-entry[data-timeline-key]")]
        .find((entry) => entry.dataset.timelineKey === value.key);
      if (!row) return false;
      node.scrollTop += row.getBoundingClientRect().top - node.getBoundingClientRect().top - value.offset;
    }
    setWindowState((old) => ({ ...old, top: Math.max(0, relative), height: node.clientHeight, focused: null }));
    return true;
  }

  return { virtual, list, offsets, indices, sync, focus, blur, currentAnchor, restoreAnchor };
}
