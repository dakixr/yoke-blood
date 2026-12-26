import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { Icon } from "../components/icons.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { isExchange, rewindMove, rewindStops } from "./rewind-logic.js";

const DISSOLVE_MS = 420;
/** The part of the remaining way covered each 60th of a second. */
const PULL = 0.2;

function still() { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; }

function rowOf(node, key) {
  return [...node.querySelectorAll(".timeline-virtual-row[data-timeline-key]")].find((row) => row.dataset.timelineKey === key) || null;
}

/** The prompt leaves the conversation for the editor. */
function flyToComposer(row) {
  const from = row?.querySelector(".turn__body");
  const to = document.querySelector("textarea.composer-input");
  if (!from || !to || still()) return;
  const start = from.getBoundingClientRect();
  const end = to.getBoundingClientRect();
  const copy = from.cloneNode(true);
  copy.classList.add("rewind-flight");
  Object.assign(copy.style, { left: `${start.left}px`, top: `${start.top}px`, width: `${start.width}px`, maxHeight: `${Math.min(start.height, 240)}px` });
  document.body.append(copy);
  copy.animate([
    { transform: "none", opacity: 1 },
    { transform: `translate(${end.left - start.left}px, ${end.top - start.top}px)`, opacity: 0.9, offset: 0.8 },
    { transform: `translate(${end.left - start.left}px, ${end.top - start.top}px) scale(.98)`, opacity: 0 },
  ], { duration: DISSOLVE_MS + 80, easing: "cubic-bezier(.3,.7,.2,1)" }).finished.finally(() => copy.remove());
}

/**
 * Going back inside the conversation: a mark glides between prompts and answers, what comes after
 * it fades, and dissolves once the choice is made.
 */
export function useRewind({ sessionID, items, messages, viewport, virtual, followingRef, busy, onDone }) {
  const mode = useStore((state) => state.ui.rewind?.sessionID === sessionID ? state.ui.rewind : null);
  const [key, setKey] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const marker = useRef(null);
  const pointer = useRef(null);
  const motion = useRef(null);
  const stops = useMemo(() => mode ? rewindStops(items, messages) : [], [mode, items, messages]);
  const index = useMemo(() => key ? items.findIndex((item) => item.key === key) : -1, [items, key]);
  const latest = useRef({});
  latest.current = { items, stops, key, index, virtual, leaving };

  const choose = (next, { scroll = true } = {}) => {
    if (!next || latest.current.leaving) return;
    if (motion.current) motion.current.scrolls = scroll;
    setKey(next);
  };
  const commit = async (target = latest.current.key) => {
    const item = latest.current.items.find((entry) => entry.key === target);
    if (!item || latest.current.leaving) return;
    latest.current.leaving = true;
    setLeaving(true);
    try {
      if (item.message.type === "user") flyToComposer(rowOf(viewport.current, target));
      // The rows are gone as soon as the daemon has moved, so it moves when they have faded.
      if (!still()) await new Promise((done) => setTimeout(done, DISSOLVE_MS));
      if (await controller.rewind(sessionID, item.message.id)) {
        controller.closeRewind();
        onDone();
        return;
      }
    } catch (error) { controller.notice(error?.message || String(error)); }
    setLeaving(false);
  };

  useLayoutEffect(() => {
    if (!mode) {
      setKey(null);
      setLeaving(false);
      motion.current = null;
      return undefined;
    }
    const chosen = mode.entryID && items.find((item) => item.message?.id === mode.entryID)?.key;
    const first = chosen || stops.at(-1);
    if (!first) {
      controller.notice("There is no earlier message to go back to.");
      controller.closeRewind();
      return undefined;
    }
    followingRef.current = false;
    motion.current = { box: null, scroll: viewport.current.scrollTop, scrolls: !chosen };
    setKey(first);
    if (!chosen) return undefined;
    // Chosen from the message itself: show the mark, then go.
    const timer = setTimeout(() => void commit(first), still() ? 0 : 260);
    return () => clearTimeout(timer);
  }, [mode]);

  useEffect(() => { if (mode && busy) controller.closeRewind(); }, [mode, busy]);

  // One loop moves the view and the mark, so a key pressed on the way only changes where they go.
  useEffect(() => {
    if (!mode) return undefined;
    let frame;
    let before = performance.now();
    const step = (now) => {
      frame = requestAnimationFrame(step);
      const node = viewport.current;
      const move = motion.current;
      const { key: target, index: at, virtual: rows } = latest.current;
      if (!node || !move || !target) return;
      const pull = still() ? 1 : 1 - (1 - PULL) ** Math.min(6, (now - before) / 16.7);
      before = now;
      const bounds = node.getBoundingClientRect();
      const row = rowOf(node, target);
      const body = row?.querySelector(".turn__body") || row;
      const box = body?.getBoundingClientRect();
      const top = box ? box.top - bounds.top + node.scrollTop : (rows.list.current?.offsetTop || 0) + (rows.offsets[at] || 0);
      if (move.scrolls) {
        // Measuring rows above can move the view too.
        if (Math.abs(node.scrollTop - move.scroll) > 2) move.scroll = node.scrollTop;
        const want = Math.max(0, Math.min(node.scrollHeight - node.clientHeight, top - node.clientHeight * 0.28));
        move.scroll += (want - move.scroll) * pull;
        if (Math.abs(want - move.scroll) < 0.5) move.scroll = want;
        node.scrollTop = move.scroll;
      } else move.scroll = node.scrollTop;
      if (!box || !marker.current) return;
      // The buttons under an answer are hidden, but keep their place.
      const buttons = body.querySelector(".turn__copy")?.getBoundingClientRect().height || 0;
      const want = { x: box.left - bounds.left - 8, y: top - 6, w: box.width + 16, h: box.height - buttons + 12 };
      // It comes up from the prompt.
      move.box ||= { x: want.x, y: node.scrollTop + node.clientHeight, w: want.w, h: 40 };
      for (const side of ["x", "y", "w", "h"]) {
        move.box[side] += (want[side] - move.box[side]) * pull;
        if (Math.abs(want[side] - move.box[side]) < 0.4) move.box[side] = want[side];
      }
      Object.assign(marker.current.style, { transform: `translate(${move.box.x}px, ${move.box.y}px)`, width: `${move.box.w}px`, height: `${move.box.h}px`, opacity: 1 });
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [mode]);

  useEffect(() => {
    if (!mode) return undefined;
    const onKeyDown = (event) => {
      if (event.metaKey || event.altKey || event.ctrlKey || ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (latest.current.leaving) return;
      if (event.key === "Escape" || event.key === "q") return controller.closeRewind();
      if (event.key === "Enter") return event.repeat ? undefined : void commit();
      const at = latest.current.stops.indexOf(latest.current.key);
      const next = rewindMove(event.key, at, latest.current.stops.length);
      if (next === null) return;
      if (next === at && at === 0) void controller.loadOlderMessages(sessionID).catch(() => {});
      choose(latest.current.stops[next]);
    };
    // Anything outside the conversation is a way out.
    const onPointerDown = (event) => { if (!event.target.closest?.(".timeline-wrap") && !latest.current.leaving) controller.closeRewind(); };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [mode]);

  if (!mode) return { active: false, rowClass: () => "", rowStyle: () => undefined, handlers: {}, marker: null, hint: null };
  const stopAt = (event) => {
    const found = event.target.closest?.(".timeline-virtual-row")?.dataset.timelineKey;
    return latest.current.stops.includes(found) ? found : null;
  };
  const prompt = items[index]?.message?.type === "user";
  const gone = (at) => at > index || (prompt && at === index);
  const later = items.slice(index + 1).filter(isExchange).length;
  return {
    active: true,
    rowClass: (at) => [
      stops.includes(items[at].key) ? "is-rewind-stop" : "",
      index >= 0 && at > index ? "is-later" : "",
      leaving && gone(at) ? "is-dissolving" : "",
    ].join(" "),
    rowStyle: (at) => leaving && gone(at) ? { "--after": Math.min(8, at - index) } : undefined,
    handlers: {
      onMouseMoveCapture: (event) => {
        // Scrolling under a resting pointer also reports a move.
        const at = pointer.current;
        pointer.current = { x: event.clientX, y: event.clientY };
        if (!at || (at.x === event.clientX && at.y === event.clientY)) return;
        choose(stopAt(event), { scroll: false });
      },
      onWheelCapture: () => { if (motion.current) motion.current.scrolls = false; },
      onTouchMoveCapture: () => { if (motion.current) motion.current.scrolls = false; },
      onClickCapture: (event) => {
        event.preventDefault();
        event.stopPropagation();
        const found = stopAt(event);
        if (!found) return;
        choose(found, { scroll: false });
        void commit(found);
      },
    },
    marker: html`<div ref=${marker} class=${`rewind-marker ${leaving ? "is-leaving" : ""}`} aria-hidden="true"></div>`,
    hint: html`<div class=${`rewind-hint ${leaving ? "is-leaving" : ""}`}>
      <${Icon} name="rewind" />
      <span role="status"><strong>${prompt ? "Edit this prompt" : "Continue from this answer"}</strong>${later ? html`<span class="rewind-hint__later">${later} later ${later === 1 ? "message goes" : "messages go"}</span>` : null}</span>
      <span class="rewind-hint__keys"><kbd>↑</kbd><kbd>↓</kbd><kbd>↵</kbd></span>
      <button type="button" class="quiet-button" title="Cancel · Esc" aria-label="Cancel rewind" onClick=${() => controller.closeRewind()}><${Icon} name="close" size=${14} /></button>
    </div>`,
  };
}
