import { useEffect, useState } from "../../../vendor/htm-preact.js";
import { getSessionComposerDraft, subscribeSessionComposerDrafts } from "../../state/session-composer-drafts.js";

export function useSessionComposerDraft(sessionID) {
  const [, rerender] = useState(0);
  useEffect(() => subscribeSessionComposerDrafts(
    () => rerender((value) => value + 1),
  ), []);
  return getSessionComposerDraft(sessionID);
}

export function resizeComposerInput(input) {
  if (!input) return;
  input.style.height = "auto";
  const styles = window.getComputedStyle(input);
  const minHeight = Number.parseFloat(styles.minHeight) || 0;
  const parsedMaxHeight = Number.parseFloat(styles.maxHeight);
  const maxHeight = Number.isFinite(parsedMaxHeight) ? parsedMaxHeight : input.scrollHeight;
  input.style.height = `${Math.ceil(Math.max(minHeight, Math.min(input.scrollHeight, maxHeight)))}px`;
  input.style.overflowY = input.scrollHeight > maxHeight + 1 ? "auto" : "hidden";
}
