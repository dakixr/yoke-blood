import { html, useLayoutEffect, useRef, useState } from "../../../vendor/htm-preact.js";
import { panelPosition } from "./selection.js";

const SEND_KEYS = /^Mac/i.test(globalThis.navigator?.platform || "") ? "⌘↵" : "Ctrl+↵";

/** Puts a fixed panel beside `rect` or under `point`, inside `bounds()`. */
export function usePanelPosition({ rect, point = null, under = false, bounds }) {
  const panel = useRef(null);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    node.style.left = "0px";
    const { x, y } = panelPosition({
      rect, point, under, bounds: bounds(), size: { width: node.offsetWidth, height: node.offsetHeight },
      screen: { width: window.innerWidth, height: window.innerHeight },
    });
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
  });
  return panel;
}

/** A comment on a quote. Enter or a click elsewhere keeps it, and Esc leaves it as it was. */
export function CommentBox({ comment = "", rect, bounds, onSave, onSend, onClose }) {
  const [text, setText] = useState(comment);
  const panel = usePanelPosition({ rect, under: true, bounds });
  const input = useRef(null);
  const latest = useRef(null);
  latest.current = () => onSave(text);
  // Before the box is on screen, or a quick click elsewhere would be missed.
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    const outside = (event) => { if (!panel.current?.contains(event.target)) latest.current(); };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, []);
  const onKeyDown = (event) => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Escape") onClose();
    else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) onSend(text);
    else if (event.key === "Enter" && !event.shiftKey) onSave(text);
    else return;
    event.preventDefault();
  };
  return html`<div ref=${panel} class="cite-comment" role="dialog" aria-label="Comment on the quote" onKeyDown=${onKeyDown}>
    <textarea ref=${input} rows="2" value=${text} placeholder="Add a comment (optional)" aria-label="Comment" onInput=${(event) => setText(event.currentTarget.value)}></textarea>
    <div class="cite-comment__actions">
      <button type="button" onClick=${() => onSend(text)}>Send <kbd>${SEND_KEYS}</kbd></button>
      <button type="button" class="primary" onClick=${() => onSave(text)}>Done <kbd>↵</kbd></button>
    </div>
  </div>`;
}
