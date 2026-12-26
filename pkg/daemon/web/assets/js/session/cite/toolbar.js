import { html, useEffect, useRef, useState } from "../../../vendor/htm-preact.js";
import { Icon } from "../../components/icons.js";
import { CITATION_CHARACTERS } from "../../lib/citations.js";
import { randomUUID } from "../../lib/id.js";
import { getSessionComposerDraft, updateSessionComposerDraft } from "../../state/session-composer-drafts.js";
import { sendPrompt } from "./bridge.js";
import { CommentBox, usePanelPosition } from "./comment-box.js";
import { highlightQuote, selectedQuote } from "./selection.js";

/** Keys and fingers change a selection step by step. */
const SETTLE_MS = 250;

export function updateCitation(sessionID, id, comment) {
  updateSessionComposerDraft(sessionID, (draft) => ({
    citations: (draft.citations || []).map((item) => item.id === id ? { ...item, comment: comment.trim() } : item),
  }));
}

/** Offers to quote what is selected in a reply, and then asks for a comment on it. */
export function CiteSelection({ sessionID, viewport, disabled = false }) {
  const [pick, setPick] = useState(null);
  const [commenting, setCommenting] = useState(null);
  const toolbar = useRef(null);
  const bounds = () => viewport.current?.getBoundingClientRect() || { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };

  useEffect(() => { setPick(null); setCommenting(null); }, [sessionID, disabled]);
  useEffect(() => {
    if (disabled) return undefined;
    const scroller = viewport.current;
    let pressed = false;
    let timer;
    const inside = (event) => toolbar.current?.contains(event.target);
    const look = (point) => {
      const quote = selectedQuote(viewport.current, window.getSelection());
      const rect = quote?.range.getBoundingClientRect();
      const area = bounds();
      const visible = rect && rect.bottom > area.top && rect.top < area.bottom;
      // A selection that did not change keeps the toolbar where it is.
      setPick((old) => !visible ? null : old?.text === quote.text ? old : { ...quote, rect, point });
    };
    const later = (delay) => {
      clearTimeout(timer);
      timer = setTimeout(() => look(null), delay);
    };
    const onPointerDown = (event) => {
      if (inside(event) || event.pointerType === "touch") return;
      clearTimeout(timer);
      pressed = event.button === 0;
      setPick(null);
    };
    const onMouseUp = (event) => {
      if (!pressed) return;
      pressed = false;
      // After a double click the mouse stays free for a third one.
      const point = event.detail > 1 ? null : { x: event.clientX, y: event.clientY };
      clearTimeout(timer);
      timer = setTimeout(() => look(point), 0);
    };
    const onSelection = () => {
      if (pressed) return;
      if (window.getSelection()?.isCollapsed) { clearTimeout(timer); setPick(null); } else later(SETTLE_MS);
    };
    const onScroll = () => {
      setPick(null);
      if (!pressed && !window.getSelection()?.isCollapsed) later(SETTLE_MS);
    };
    const onKeyDown = (event) => {
      const button = toolbar.current?.querySelector("button:enabled");
      if (!toolbar.current || event.isComposing) return;
      if (event.key === "Escape") setPick(null);
      else if (event.key === "Tab" && !event.shiftKey && button && !inside(event)) button.focus({ preventScroll: true });
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mouseup", onMouseUp);
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("keydown", onKeyDown, true);
    scroller?.addEventListener("scroll", onScroll);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("keydown", onKeyDown, true);
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [sessionID, disabled]);
  useEffect(() => commenting ? highlightQuote(commenting.range) : undefined, [commenting]);

  const cite = () => {
    const citation = { id: randomUUID(), text: pick.text, comment: "", source: pick.source };
    updateSessionComposerDraft(sessionID, (draft) => ({ citations: [...(draft.citations || []), citation] }));
    // Below the passage, about where the mouse is.
    const { left, top, bottom } = pick.rect;
    setCommenting({ id: citation.id, range: pick.range, rect: { left: pick.point ? Math.max(left, pick.point.x - 60) : left, top, bottom } });
    setPick(null);
    window.getSelection()?.removeAllRanges();
  };
  const finish = (comment, send = false) => {
    if (comment !== null && getSessionComposerDraft(sessionID).citations?.some((item) => item.id === commenting.id)) updateCitation(sessionID, commenting.id, comment);
    setCommenting(null);
    if (send) sendPrompt.call();
    else document.querySelector("textarea.composer-input")?.focus({ preventScroll: true });
  };
  if (commenting) return html`<${CommentBox} key=${commenting.id} rect=${commenting.rect} bounds=${bounds}
    onSave=${(comment) => finish(comment)} onSend=${(comment) => finish(comment, true)} onClose=${() => finish(null)} />`;
  return pick ? html`<${Toolbar} panelRef=${toolbar} pick=${pick} bounds=${bounds} onCite=${cite} />` : null;
}

function Toolbar({ panelRef, pick, bounds, onCite }) {
  const panel = usePanelPosition({ rect: pick.rect, point: pick.point, bounds });
  const long = pick.text.length > CITATION_CHARACTERS;
  return html`<div
    ref=${(node) => { panel.current = node; panelRef.current = node; }}
    class="cite-toolbar" role="toolbar" aria-label="Selection"
    onPointerDown=${(event) => event.preventDefault()}
  >
    <button type="button" disabled=${long} title=${long ? "Select a shorter passage" : "Quote this in your prompt"} onClick=${onCite}><${Icon} name="quote" size=${15} />${long ? "Too long to cite" : "Cite"}</button>
  </div>`;
}
