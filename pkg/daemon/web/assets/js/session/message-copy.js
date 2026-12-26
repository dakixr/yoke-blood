import { html, useRef, useState } from "../../vendor/htm-preact.js";
import { formatClock } from "../lib/duration.js";
import { copyRichText, copyText } from "../lib/clipboard.js";
import { Icon } from "../components/icons.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { markdownHTML } from "./markdown.js";

export function MessageActions({ text, renderedHTML, sessionID, entryID, time = null, prompt = false }) {
  const [open, setOpen] = useState(false);
  const [forking, setForking] = useState(false);
  const trigger = useRef(null);
  const canFork = useStore((state) => Boolean(state.capabilities?.features?.sessionTree)) && sessionID && entryID;
  const idle = useStore((state) => state.connection.current && ["idle", "error", undefined].includes(state.active[sessionID]?.state));
  const canCopy = Boolean(text.trim());
  if (!canCopy && !canFork) return null;

  const close = () => {
    trigger.current?.focus();
    setOpen(false);
  };
  const copy = async (format) => {
    try {
      if (format === "Markdown") {
        await copyText(text);
      } else {
        const markup = renderedHTML ?? markdownHTML(text);
        if (format === "HTML") await copyText(markup);
        else await copyRichText(markup, text);
      }
      close();
      controller.notice(`Copied as ${format}.`);
    } catch (error) {
      close();
      controller.notice(error?.message || String(error));
    }
  };
  const fork = async () => {
    setOpen(false);
    setForking(true);
    try {
      await controller.forkSession(sessionID, { fromEntryID: entryID });
    } catch (error) {
      controller.notice(error?.message || String(error));
    } finally {
      setForking(false);
    }
  };

  return html`<div class="turn__copy"
    onFocusOut=${(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown=${(event) => {
      if (open && event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    }}
  >
    ${time ? html`<time>${formatClock(time)}</time>` : null}
    ${canCopy ? html`<button type="button" class="quiet-button" ref=${trigger} title="Copy" aria-label="Copy message" aria-expanded=${open} onClick=${() => setOpen(!open)}><${Icon} name="copy" /></button>` : null}
    ${canFork ? html`<button type="button" class="quiet-button" title="Fork from here" aria-label="Fork from here" disabled=${forking} onClick=${fork}><${Icon} name="fork" /></button>` : null}
    ${canFork && prompt ? html`<button type="button" class="quiet-button" title="Go back to before this prompt" aria-label="Rewind" disabled=${!idle} onClick=${() => void controller.openRewind(sessionID, entryID)}><${Icon} name="rewind" /></button>` : null}
    ${open ? html`
      <button type="button" class="quiet-button" onClick=${() => copy("Markdown")}>Markdown</button>
      <button type="button" class="quiet-button" onClick=${() => copy("HTML")}>HTML</button>
      <button type="button" class="quiet-button" onClick=${() => copy("Rich text")}>Rich text</button>
    ` : null}
  </div>`;
}
