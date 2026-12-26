import { html, useEffect, useLayoutEffect, useRef, useState } from "../../../vendor/htm-preact.js";
import { Icon } from "../../components/icons.js";
import { CitationChips } from "../cite/quotes.js";
import { foldPaste, pasteLabelLength } from "../../lib/pastes.js";
import { controller } from "../../state/controller.js";
import { useStore } from "../../state/hooks.js";
import { runSlashCommand } from "../../state/slash-commands.js";
import { store } from "../../state/store.js";
import { shellCommand } from "../shell-run.js";
import { applySlashCompletion, handleSlashMenuKey, SlashCompletionMenu, useSlashCompletions } from "../slash-menu.js";
import { resizeComposerInput } from "./draft.js";
import { useImageAttachmentInput } from "./image-input.js";
import { ComposerImages, useImageUploads } from "./image-uploads.js";
import { useTypeToFocus } from "./type-to-focus.js";

/** Esc and then Enter within this time is a newline. */
const ESCAPE_ENTER_MS = 650;

/**
 * The text box of a session or of a new one: completion, commands, pastes, images and editing keys.
 *
 * `draft` is what it shows. `readDraft`, `updateDraft` and `clearDraft` reach the saved one, which
 * can be newer. `onEnter(event)` sends. `onTab()` may use the key and answer true. `locked` keeps
 * the text as it is while something is being sent.
 */
export function usePromptInput({
  uploadKey, draft, readDraft, updateDraft, clearDraft, sessionID = null, draftID = null, directory = "",
  enabled, locked, running = false, resizable = false, onEnter, onTab = () => false,
}) {
  const images = useStore((state) => Boolean(state.capabilities?.features?.images));
  const overlayOpen = useStore((state) => Boolean(state.ui.inspector || state.ui.commandPaletteOpen || state.ui.settingsOpen || state.ui.rewind));
  const text = draft.text || "";
  const attachments = draft.attachments || [];
  const citations = draft.citations || [];
  const removeCitation = (id) => updateDraft({ citations: (readDraft()?.citations || []).filter((item) => item.id !== id) });
  const [cursorPosition, setCursorPosition] = useState(() => text.length);
  const [expanded, setExpanded] = useState(false);
  const input = useRef(null);
  const fileInput = useRef(null);
  const escapedAt = useRef(0);
  const setText = (value) => updateDraft({ text: value });
  const uploads = useImageUploads({
    key: uploadKey, readDraft, updateDraft, inputRef: input, onCursor: setCursorPosition,
    upload: (file) => controller.upload(file, sessionID),
  });
  const imageInput = useImageAttachmentInput({ enabled: images && enabled && !locked, addFiles: uploads.add });
  const menu = useSlashCompletions({
    text, cursorPosition, enabled, sessionID, directory, hasSession: Boolean(sessionID),
    allowCommands: !attachments.length && !citations.length && !uploads.blocked,
  });
  useLayoutEffect(() => { resizeComposerInput(input.current); }, [text, expanded]);
  useEffect(() => {
    const resize = () => resizeComposerInput(input.current);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useTypeToFocus({
    enabled: !locked && !overlayOpen,
    inputRef: input,
    appendText: (chunk) => {
      const next = `${readDraft()?.text || ""}${chunk}`;
      setCursorPosition(next.length);
      setText(next);
    },
  });

  /** Runs `value` when it is a command of ours or, after `!`, of the shell. */
  const runCommand = async (value) => {
    if (attachments.length || citations.length || !store.getState().connection.current) return false;
    const command = shellCommand(value);
    if (command) {
      if (!sessionID) await controller.drafts.runShell(draftID, command);
      else {
        await controller.runShell(sessionID, command);
        clearDraft();
      }
      return true;
    }
    const result = await runSlashCommand(controller, value, { sessionID, draftID, directory });
    if (!result.handled) return false;
    menu.close();
    if (result.action === "image") fileInput.current?.click();
    if (result.clear !== false) clearDraft();
    return true;
  };
  const choose = (item, { submit = false } = {}) => {
    const completion = applySlashCompletion(text, item, { appendSpace: !submit && item.kind !== "command" });
    setText(completion.text);
    setCursorPosition(completion.cursor);
    menu.close();
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(completion.cursor, completion.cursor);
    });
    if (submit) void runCommand(completion.text).catch(controller.report);
  };
  const onKeyDown = (event) => {
    if (event.isComposing || locked) return;
    if (erasePaste(event, setText)) return;
    if (event.key === "Backspace" && citations.length && !event.currentTarget.selectionEnd) {
      event.preventDefault();
      removeCitation(citations.at(-1).id);
      return;
    }
    if (handleSlashMenuKey(event, menu, choose)) return;
    const control = event.ctrlKey && !event.metaKey ? event.key.toLowerCase() : "";
    const now = performance.now();
    if (event.key === "Escape") {
      // Not after an Esc that stopped something, or the second of two.
      if (!overlayOpen) escapedAt.current = running || now - escapedAt.current <= ESCAPE_ENTER_MS ? 0 : now;
      return;
    }
    const newline = control === "j" || (event.key === "Enter" && escapedAt.current > 0 && now - escapedAt.current <= ESCAPE_ENTER_MS);
    escapedAt.current = 0;
    if (newline) insertText(event.currentTarget, "\n", setText);
    else if (control === "u") {
      if (uploads.items.length) uploads.remove(uploads.items.at(-1).id);
      else if (attachments.length) uploads.removeAttachment(attachments.length - 1);
    } else if (event.key === "Tab" && event.shiftKey) {
      if (enabled) void controller.selection.cycleEffort();
    } else if (event.key === "Enter" && !event.shiftKey) onEnter(event);
    else if (event.key !== "Tab" || !onTab()) return;
    event.preventDefault();
  };
  const onPaste = (event) => {
    imageInput.onPaste(event);
    if (event.defaultPrevented) return;
    const label = foldPaste((event.clipboardData?.getData("text/plain") || "").replace(/\r\n?/g, "\n"));
    if (!label) return;
    event.preventDefault();
    insertText(event.currentTarget, label, setText);
  };
  const readCursor = (event) => setCursorPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
  const menuOpen = Boolean(menu.items.length || menu.loading);

  return {
    text, attachments, citations, uploads, runCommand, setCursorPosition,
    hasContent: Boolean(text.trim() || attachments.length || citations.length),
    /** The box with `footer` in its last row. */
    view: ({ className = "", inputClass = "", rows = 1, placeholder, autofocus = false, footer }) => html`<div class="composer-shell-wrap">
      <${SlashCompletionMenu} items=${menu.items} activeIndex=${menu.activeIndex} loading=${menu.loading} onChoose=${choose} />
      <div
        class=${`composer-shell ${className} ${imageInput.dragActive ? "is-image-drag-active" : ""}`}
        aria-busy=${uploads.items.some((item) => !item.error)}
        onDragEnter=${imageInput.onDragEnter}
        onDragOver=${imageInput.onDragOver}
        onDragLeave=${imageInput.onDragLeave}
        onDrop=${imageInput.onDrop}
      >
        ${imageInput.dragActive ? html`<div class="composer-drop-hint" aria-hidden="true"><span>Drop images to attach</span></div>` : null}
        ${resizable ? html`<${ResizeButton} expanded=${expanded} onToggle=${() => {
          setExpanded(!expanded);
          requestAnimationFrame(() => input.current?.focus());
        }} />` : null}
        <${CitationChips} sessionID=${sessionID} citations=${citations} disabled=${locked} onRemove=${removeCitation} />
        <${ComposerImages} attachments=${attachments} uploads=${uploads} sessionID=${sessionID} />
        <textarea
          ref=${input}
          class=${`composer-input ${inputClass} ${expanded ? "is-expanded" : ""}`}
          rows=${rows}
          autofocus=${autofocus}
          value=${text}
          aria-label="Prompt"
          aria-autocomplete="list"
          aria-controls=${menuOpen ? "slash-completion-menu" : undefined}
          aria-expanded=${menuOpen}
          aria-activedescendant=${menu.items[menu.activeIndex] ? `slash-completion-menu-option-${menu.activeIndex}` : undefined}
          placeholder=${placeholder}
          readOnly=${locked}
          aria-busy=${locked}
          onInput=${(event) => { setText(event.currentTarget.value); readCursor(event); }}
          onSelect=${readCursor}
          onKeyDown=${onKeyDown}
          onPaste=${onPaste}
        ></textarea>
        <div class="composer-footer">
          <div class="composer-footer__left">
            ${images ? html`<button class="quiet-button composer-image-button" type="button" title="Attach images" aria-label="Attach images" disabled=${!enabled || locked} onClick=${() => fileInput.current?.click()}><${Icon} name="image" size=${18} /></button>` : null}
            <input ref=${fileInput} class="visually-hidden" type="file" accept="image/*" multiple onChange=${(event) => { void uploads.add([...event.currentTarget.files]); event.currentTarget.value = ""; }} />
          </div>
          ${footer}
        </div>
      </div>
    </div>`,
  };
}

function ResizeButton({ expanded, onToggle }) {
  return html`<button
    class="composer-resize-button"
    type="button"
    aria-pressed=${expanded}
    aria-label=${expanded ? "Use compact prompt editor" : "Use larger prompt editor"}
    title=${expanded ? "Compact prompt editor" : "Expand prompt editor"}
    onPointerDown=${(event) => event.preventDefault()}
    onClick=${onToggle}
  ><${Icon} name=${expanded ? "shrink" : "expand"} size=${14} /></button>`;
}

/** Backspace takes the label of a long paste as one character. */
function erasePaste(event, apply) {
  if (event.key !== "Backspace" || event.metaKey || event.ctrlKey || event.altKey) return false;
  const input = event.currentTarget;
  if (input.selectionStart !== input.selectionEnd) return false;
  const length = pasteLabelLength(input.value.slice(0, input.selectionStart));
  if (!length) return false;
  event.preventDefault();
  input.setSelectionRange(input.selectionStart - length, input.selectionStart);
  insertText(input, "", apply);
  return true;
}

function insertText(textarea, insertion, apply) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  const next = `${textarea.value.slice(0, start)}${insertion}${textarea.value.slice(end)}`;
  const cursor = start + insertion.length;
  apply(next);
  requestAnimationFrame(() => {
    textarea.focus();
    textarea.setSelectionRange(cursor, cursor);
  });
}
