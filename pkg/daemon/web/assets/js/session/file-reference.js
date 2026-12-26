import { html, useLayoutEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";
import { copyText } from "../lib/clipboard.js";
import { controller } from "../state/controller.js";

export function FileReferencePopup({ path, directory, trigger, onClose }) {
  const popup = useRef(null);
  const active = useRef(false);
  const [reference, setReference] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const node = popup.current;
    const abort = new AbortController();
    active.current = true;
    const place = () => {
      if (!trigger.isConnected) { node.hidePopover(); return; }
      const anchor = trigger.getBoundingClientRect();
      const { width, height } = node.getBoundingClientRect();
      const gap = 6;
      const edge = 8;
      const viewport = document.documentElement;
      const below = anchor.bottom + gap;
      const top = below + height <= viewport.clientHeight - edge
        ? below : anchor.top - gap - height;
      node.style.left = `${Math.max(edge, Math.min(anchor.left, viewport.clientWidth - width - edge))}px`;
      node.style.top = `${Math.max(edge, Math.min(top, viewport.clientHeight - height - edge))}px`;
    };
    node.showPopover({ source: trigger });
    trigger.setAttribute("aria-expanded", "true");
    place();
    node.focus({ preventScroll: true });
    const resize = new ResizeObserver(place);
    resize.observe(node);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { capture: true, passive: true });
    api.fileReference(path, directory, { signal: abort.signal }).then((result) => {
      if (active.current) setReference(result);
    }).catch((failure) => {
      if (!abort.signal.aborted) setError(failure.message);
    });
    return () => {
      active.current = false;
      abort.abort();
      resize.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      trigger.setAttribute("aria-expanded", "false");
    };
  }, [path, directory, trigger]);

  async function run(action, notice) {
    setError("");
    setBusy(true);
    try {
      await action();
      if (!active.current) return;
      popup.current.hidePopover();
      trigger.focus({ preventScroll: true });
      controller.notice(notice);
    } catch (failure) {
      if (active.current) setError(failure.message);
    } finally {
      if (active.current) setBusy(false);
    }
  }

  const fullPath = reference?.path ?? path;
  const filename = fullPath.split(/[\\/]/).at(-1);
  return html`<div popover="auto" class="chat-file-popup" ref=${popup} tabindex="-1" role="group" aria-label="File actions"
    onToggle=${(event) => { if (event.newState === "closed") onClose(); }}>
    <code class="chat-file-popup__name" title=${fullPath}>${filename}</code>
    <button type="button" class="chat-file-popup__action" disabled=${!reference || Boolean(reference.openUnavailable) || busy}
      onClick=${() => run(() => api.openFileReference(reference.path), "Opened in the default app.")}><span aria-hidden="true">↗</span>Open</button>
    <button type="button" class="chat-file-popup__action" disabled=${!reference || busy}
      onClick=${() => run(() => copyText(reference.path, { container: popup.current }), "Copied file path.")}><span aria-hidden="true">⧉</span>Copy path</button>
    ${reference?.openUnavailable ? html`<small>${reference.openUnavailable}</small>` : null}
    ${error ? html`<small role="alert">${error}</small>` : null}
  </div>`;
}
