import { useLayoutEffect, useRef } from "../../../vendor/htm-preact.js";

const EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
].join(",");

const FLOATING_LAYER_SELECTOR = [
  '[role="dialog"][aria-modal="true"]',
  "dialog[open]",
  ".modal-backdrop",
  "details[open]",
].join(",");

function eventPathContainsSelector(event, selector) {
  const path = event.composedPath?.() || [];
  const targets = path.length ? path : [event.target];
  return targets.some((target) => target instanceof Element && target.closest(selector));
}

export function shouldRedirectInputToComposer(event) {
  if (event.defaultPrevented) return false;
  if (eventPathContainsSelector(event, EDITABLE_SELECTOR)) return false;
  return !document.querySelector(FLOATING_LAYER_SELECTOR);
}

export function typedComposerText(event) {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.key.length !== 1 || event.key === " ") return null;
  return shouldRedirectInputToComposer(event) ? event.key : null;
}

export function pastedComposerText(event) {
  const clipboard = event.clipboardData;
  if (!clipboard || clipboard.files?.length) return null;
  if (!shouldRedirectInputToComposer(event)) return null;
  return clipboard.getData("text/plain") || null;
}

export function useTypeToFocus({ enabled, inputRef, appendText }) {
  const appendRef = useRef(appendText);
  appendRef.current = appendText;

  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const redirect = (event, text) => {
      event.preventDefault();
      event.stopPropagation();
      appendRef.current(text);
      requestAnimationFrame(() => {
        const input = inputRef.current;
        if (!input) return;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
    };
    const onKeyDown = (event) => {
      const text = typedComposerText(event);
      if (text !== null) redirect(event, text);
    };
    const onPaste = (event) => {
      const text = pastedComposerText(event);
      if (text !== null) redirect(event, text);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("paste", onPaste, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("paste", onPaste, true);
    };
  }, [enabled, inputRef]);
}
