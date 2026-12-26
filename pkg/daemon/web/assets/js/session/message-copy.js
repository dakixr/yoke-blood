import { html, useRef, useState } from "../../vendor/htm-preact.js";
import { copyRichText, copyText } from "../lib/clipboard.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { markdownHTML } from "./markdown.js";

export function MessageActions({ text, renderedHTML, sessionID, entryID }) {
  const [open, setOpen] = useState(false);
  const [forking, setForking] = useState(false);
  const trigger = useRef(null);
  const canFork = useStore((state) => Boolean(state.capabilities?.features?.sessionTree)) && sessionID && entryID;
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
    ${canCopy ? html`<button type="button" class="quiet-button" ref=${trigger} aria-label="Copy message" aria-expanded=${open} onClick=${() => setOpen(!open)}>Copy</button>` : null}
    ${canFork ? html`<button type="button" class="quiet-button" disabled=${forking} onClick=${fork}>Fork from here</button>` : null}
    ${open ? html`
      <button type="button" class="quiet-button" onClick=${() => copy("Markdown")}>Markdown</button>
      <button type="button" class="quiet-button" onClick=${() => copy("HTML")}>HTML</button>
      <button type="button" class="quiet-button" onClick=${() => copy("Rich text")}>Rich text</button>
    ` : null}
  </div>`;
}
