import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import {
  clearSessionComposerDraft,
  getSessionComposerDraft,
  updateSessionComposerDraft,
} from "../state/session-composer-drafts.js";
import { store } from "../state/store.js";
import { workspaceUnavailable } from "../state/workspace/status.js";
import { resizeComposerInput, useSessionComposerDraft } from "./composer/draft.js";
import { mergeRecoveredDraft } from "./composer/draft-recovery.js";
import { LocationPicker } from "./location-picker.js";
import { ModelSelectionControl } from "./model-picker.js";
import { findSelectedModel } from "./model-picker-logic.js";
import { useTypeToFocus } from "./composer/type-to-focus.js";
import { ComposerImages, isImageFile, useImageUploads } from "./composer/image-uploads.js";
import { imageUploadEntries } from "../state/image-uploads.js";
import { Icon } from "../components/icons.js";
import { shellCommand } from "./shell-run.js";
import { foldPaste, pasteLabelLength } from "../lib/pastes.js";
import {
  applySlashCompletion,
  handleSlashMenuKey,
  SlashCompletionMenu,
  useSlashCompletions,
} from "./slash-menu.js";

export function SessionComposer({ sessionID, session, runtime, data, attentionCount = 0 }) {
  const capabilities = useStore((state) => state.capabilities);
  const connected = useStore((state) => state.connection.current);
  const unavailable = Boolean(workspaceUnavailable(session, runtime));
  const overlayOpen = useStore((state) => Boolean(state.ui.inspector || state.ui.commandPaletteOpen || state.ui.settingsOpen || state.ui.rewind));
  const draft = useSessionComposerDraft(sessionID);
  const text = draft.text || "";
  const attachments = draft.attachments || [];
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [coldChoice, setColdChoice] = useState(null);
  const [customColdSelection, setCustomColdSelection] = useState(null);
  const [coldNow, setColdNow] = useState(() => Date.now());
  const [cursorPosition, setCursorPosition] = useState(() => text.length);
  const fileInput = useRef(null);
  const promptInput = useRef(null);
  const escapePrefixAt = useRef(0);

  const setText = (value) => updateSessionComposerDraft(sessionID, { text: value });
  const imageUploads = useImageUploads({
    key: `session:${sessionID}`,
    readDraft: () => getSessionComposerDraft(sessionID),
    updateDraft: (patch) => updateSessionComposerDraft(sessionID, patch),
    upload: (file) => controller.upload(file, sessionID),
    inputRef: promptInput,
    onCursor: setCursorPosition,
  });
  useEffect(() => {
    setBusy(false);
    setExpanded(false);
    setCursorPosition(text.length);
  }, [sessionID]);
  useEffect(() => {
    if (!data?.editorHandoff) return;
    updateSessionComposerDraft(sessionID, (current) => ({
      text: current.text?.length ? current.text : data.editorHandoff,
    }));
    if (!text.length) setCursorPosition(data.editorHandoff.length);
    controller.clearEditorHandoff(sessionID);
  }, [data?.editorHandoff, sessionID]);
  useLayoutEffect(() => {
    resizeComposerInput(promptInput.current);
  }, [text, expanded]);
  useEffect(() => {
    const resize = () => resizeComposerInput(promptInput.current);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useTypeToFocus({
    enabled: !busy && !overlayOpen,
    inputRef: promptInput,
    appendText: (chunk) => updateSessionComposerDraft(sessionID, (current) => {
      const nextText = `${current.text || ""}${chunk}`;
      setCursorPosition(nextText.length);
      return { text: nextText };
    }),
  });

  const hasContent = Boolean(text.trim() || attachments.length);
  const stopping = runtime?.state === "stopping";
  const running = runtime?.state === "running" || stopping || runtime?.state === "waiting_input";
  const compacting = runtime?.activity === "Compacting";
  const canSteer = Boolean(capabilities?.features?.steering) && !compacting;
  const eligibleAfter = session.coldCompaction?.eligibleAfter;
  const eligibleTime = eligibleAfter ? Date.parse(eligibleAfter) : null;
  const coldAvailable = Boolean(session.coldCompaction) &&
    Number.isFinite(eligibleTime) && coldNow >= eligibleTime &&
    !running && !attentionCount;
  const coldEnabled = coldAvailable && (coldChoice ?? Boolean(session.coldCompaction?.enabled));
  const coldSelection = customColdSelection ?? session.coldCompaction?.defaultSelection;
  const coldNeedsModel = coldEnabled && (!coldSelection?.provider || !coldSelection?.model);
  useEffect(() => {
    const now = Date.now();
    setColdNow(now);
    if (!Number.isFinite(eligibleTime) || eligibleTime <= now) return;
    const timer = setTimeout(() => {
      setColdNow(Date.now());
      if (store.getState().connection.current) void controller.refreshSessionSummary(sessionID).catch(() => {});
    }, Math.min(eligibleTime - now + 1, 2147483647));
    return () => clearTimeout(timer);
  }, [eligibleTime, sessionID]);
  useEffect(() => {
    setColdChoice(null);
    setCustomColdSelection(null);
  }, [coldAvailable, sessionID]);
  const slashMenu = useSlashCompletions({
    text,
    cursorPosition,
    enabled: connected && !unavailable,
    allowCommands: !attachments.length && !imageUploads.blocked,
    sessionID,
    directory: session.location.directory,
    hasSession: true,
  });
  const executeSlash = async (value) => {
    if (!store.getState().connection.current) return false;
    const result = await controller.runSlashCommand(value, {
      sessionID,
      directory: session.location.directory,
    });
    if (!result.handled) return false;
    slashMenu.close();
    if (result.action === "image") fileInput.current?.click();
    if (result.clear !== false) clearSessionComposerDraft(sessionID);
    return true;
  };
  const chooseSlash = (item, { submit: shouldSubmit = false } = {}) => {
    const completion = applySlashCompletion(text, item, {
      appendSpace: !shouldSubmit && item.kind !== "command",
    });
    setText(completion.text);
    setCursorPosition(completion.cursor);
    slashMenu.close();
    requestAnimationFrame(() => {
      promptInput.current?.focus();
      promptInput.current?.setSelectionRange(completion.cursor, completion.cursor);
    });
    if (shouldSubmit) void executeSlash(completion.text).catch((error) => controller.notice(error?.message || String(error)));
  };
  const submit = async (delivery) => {
    if (!hasContent || busy || !store.getState().connection.current || unavailable || imageUploads.isBlocked()) return;
    if (coldNeedsModel) return;
    const submittedText = text;
    const submittedAttachments = [...attachments];
    const coldCompaction = coldEnabled && delivery === "steer"
      ? { ...coldSelection, reasoningEffort: coldSelection.reasoningEffort || null } : null;
    let handedOff = false;
    setBusy(true);
    try {
      const command = attachments.length ? null : shellCommand(text);
      if (command) {
        await controller.runShell(sessionID, command);
        clearSessionComposerDraft(sessionID);
        return;
      }
      if (!attachments.length && await executeSlash(text)) {
        setColdChoice(null);
        setCustomColdSelection(null);
        return;
      }
      if (!store.getState().connection.current) return;
      // Hand ownership to the optimistic transcript before the network round
      // trip. The composer must never show the same prompt at the same time as
      // the optimistic user row.
      clearSessionComposerDraft(sessionID);
      handedOff = true;
      await controller.submitPrompt(sessionID, {
        text: submittedText,
        attachments: submittedAttachments,
        delivery,
        coldCompaction,
      });
      setColdChoice(null);
      setCustomColdSelection(null);
    } catch (error) {
      if (handedOff) updateSessionComposerDraft(sessionID, (current) => mergeRecoveredDraft(
        current,
        submittedText,
        submittedAttachments,
        imageUploadEntries(`session:${sessionID}`),
      ));
      controller.notice(error?.message || String(error));
    } finally {
      setBusy(false);
    }
  };
  const onKeyDown = (event) => {
    if (event.isComposing) return;
    if (busy) return;
    if (erasePaste(event, setText)) return;
    if (handleSlashMenuKey(event, slashMenu, chooseSlash)) return;
    const key = event.key.toLowerCase();
    if (event.key === "Escape") {
      if (overlayOpen) return;
      // Esc then Enter is a newline, unless Esc stopped something or was the second of two.
      const now = performance.now();
      escapePrefixAt.current = running || now - escapePrefixAt.current <= 650 ? 0 : now;
      return;
    }
    if (event.ctrlKey && !event.metaKey && key === "j") {
      event.preventDefault();
      insertTextareaText(event.currentTarget, "\n", setText);
      return;
    }
    if (event.ctrlKey && !event.metaKey && key === "u") {
      event.preventDefault();
      if (imageUploads.items.length) imageUploads.remove(imageUploads.items.at(-1).id);
      else if (attachments.length) imageUploads.removeAttachment(attachments.length - 1);
      return;
    }
    if (event.key === "Tab" && event.shiftKey) {
      event.preventDefault();
      if (connected && !unavailable) void controller.cycleReasoningEffort();
      return;
    }
    if (event.key === "Enter" && escapePrefixAt.current > 0 && performance.now() - escapePrefixAt.current <= 650) {
      escapePrefixAt.current = 0;
      event.preventDefault();
      insertTextareaText(event.currentTarget, "\n", setText);
      return;
    }
    escapePrefixAt.current = 0;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit(running && (!canSteer || stopping) ? "queue" : "steer");
      return;
    }
    if (event.key === "Tab" && !event.shiftKey && running && hasContent) {
      event.preventDefault();
      void submit("queue");
    }
  };
  const addFiles = imageUploads.add;
  const imageInput = useImageAttachmentInput({
    enabled: Boolean(capabilities?.features?.images && connected && !unavailable && !busy),
    addFiles,
  });
  const selectionControls = html`<div class="composer-meta-row">
      <${ContextWindowUsage} sessionID=${sessionID} directory=${session.location.directory} selection=${session.selection} usage=${data?.contextUsage ?? session.contextUsage} />
      <${ModelSelectionControl} key=${`${sessionID}:${session.location.directory}`} directory=${session.location.directory} selection=${session.selection} sessionID=${sessionID} disabled=${unavailable || !connected || running} />
    </div>`;
  const toggleCold = async (enabled) => {
    setColdChoice(enabled);
    try { await api.setCold(sessionID, enabled); }
    catch (error) { setColdChoice(null); controller.notice(error?.message || String(error)); }
  };
  const coldControls = coldAvailable ? html`<div class="cold-compaction">
    <label class="cold-compaction__toggle">
      <input type="checkbox" checked=${coldEnabled} disabled=${unavailable || !connected || busy}
        onChange=${(event) => void toggleCold(event.currentTarget.checked)} />
      <span>Prompt cache likely expired. Compact before sending.</span>
    </label>
    ${coldEnabled ? html`<div class="cold-compaction__options">
      <${ModelSelectionControl} key=${`cold:${sessionID}`} directory=${session.location.directory}
        selection=${coldSelection} onDraftChange=${setCustomColdSelection} autoSelectDefault=${false}
        disabled=${unavailable || !connected || busy} />
      <div class="cold-compaction__notice" role="status">
        ${coldNeedsModel ? "Choose a model for compaction." :
          coldSelection.provider !== session.selection?.provider
            ? `Conversation context will be sent to ${coldSelection.provider} for compaction, a different provider from this session. The session model does not change.`
            : "Only this message uses this compaction model. The session model does not change."}
      </div>
    </div>` : html`<div class="cold-compaction__notice">Off for this session until you turn it back on.</div>`}
  </div>` : null;
  const resizeButton = html`<button
    class="composer-resize-button"
    type="button"
    aria-pressed=${expanded}
    aria-label=${expanded ? "Use compact prompt editor" : "Use larger prompt editor"}
    title=${expanded ? "Compact prompt editor" : "Expand prompt editor"}
    onPointerDown=${(event) => event.preventDefault()}
    onClick=${() => {
      setExpanded((value) => !value);
      requestAnimationFrame(() => promptInput.current?.focus());
    }}
  ><${Icon} name=${expanded ? "shrink" : "expand"} size=${14} /></button>`;

  return html`<div class="composer-region">
    ${attentionCount ? html`<div class="composer-attention-note">Resolve the required ${attentionCount === 1 ? "action" : "actions"} above. You can still queue a follow-up here.</div>` : null}
    ${coldControls}
    <div class="composer-shell-wrap">
      <${SlashCompletionMenu} items=${slashMenu.items} activeIndex=${slashMenu.activeIndex} loading=${slashMenu.loading} onChoose=${chooseSlash} />
      <div
        class=${`composer-shell ${imageInput.dragActive ? "is-image-drag-active" : ""}`}
        aria-busy=${imageUploads.items.some((item) => !item.error)}
        onDragEnter=${imageInput.onDragEnter}
        onDragOver=${imageInput.onDragOver}
        onDragLeave=${imageInput.onDragLeave}
        onDrop=${imageInput.onDrop}
      >
      ${imageInput.dragActive ? html`<div class="composer-drop-hint" aria-hidden="true"><span>Drop images to attach</span></div>` : null}
      ${resizeButton}
      <${ComposerImages} attachments=${attachments} uploads=${imageUploads} sessionID=${sessionID} />
      <textarea
        ref=${promptInput}
        class=${`composer-input ${expanded ? "is-expanded" : ""}`}
        rows="1"
        value=${text}
        aria-label="Prompt"
        aria-autocomplete="list"
        aria-controls=${slashMenu.items.length || slashMenu.loading ? "slash-completion-menu" : undefined}
        aria-expanded=${Boolean(slashMenu.items.length || slashMenu.loading)}
        aria-activedescendant=${slashMenu.items[slashMenu.activeIndex] ? `slash-completion-menu-option-${slashMenu.activeIndex}` : undefined}
        placeholder=${unavailable ? "Draft kept. Restore or relocate the workspace to send." : !connected ? "Reconnect to send work" : "Ask anything. @ files, $ skills, / commands, ! shell"}
        readOnly=${busy}
        aria-busy=${busy}
        onInput=${(event) => {
          setText(event.currentTarget.value);
          setCursorPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
        }}
        onSelect=${(event) => setCursorPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
        onKeyDown=${onKeyDown}
        onPaste=${(event) => pasteText(event, imageInput.onPaste, setText)}
      ></textarea>
      <div class="composer-footer">
        <div class="composer-footer__left">
          ${capabilities?.features?.images ? html`<${ImageButton} disabled=${unavailable || !connected || busy} fileInput=${fileInput} />` : null}
          <input ref=${fileInput} class="visually-hidden" type="file" accept="image/*" multiple onChange=${(event) => { void addFiles([...event.currentTarget.files]); event.currentTarget.value = ""; }} />
        </div>
        ${selectionControls}
        <div class="composer-actions">
          ${running ? html`
            <button
              type="button"
              class="composer-icon-action composer-stop-button"
              aria-label=${stopping ? "Stopping current turn" : "Stop current turn"}
              title=${stopping ? "Stopping current turn" : "Stop current turn · Esc"}
              disabled=${!connected || stopping || !runtime?.executionID}
              onClick=${() => controller.interrupt(sessionID, runtime?.executionID).catch((error) => controller.notice(error?.message || String(error)))}
            ><span aria-hidden="true" class="composer-stop-button__glyph"></span></button>
            ${canSteer && !stopping ? html`
              <button
                class="primary composer-icon-action composer-send-button"
                aria-label="Steer now"
                title="Steer now · Enter"
                disabled=${unavailable || !hasContent || busy || !connected || imageUploads.blocked}
                onClick=${() => submit("steer")}
              ><${SendArrow} /></button>
            ` : null}
            <button
              class=${canSteer && !stopping ? "secondary-action composer-queue-button" : "primary composer-queue-button"}
              aria-label="Queue message"
              title="Queue message · Tab"
              disabled=${unavailable || !hasContent || busy || !connected || imageUploads.blocked}
              onClick=${() => submit("queue")}
            ><${Icon} name="queue" size=${18} /></button>
          ` : html`
            <button
              class="primary composer-icon-action composer-send-button"
              aria-label=${busy ? "Sending message" : "Send message"}
              title="Send · Enter"
              disabled=${unavailable || !hasContent || busy || !connected || imageUploads.blocked || coldNeedsModel}
              onClick=${() => submit("steer")}
            >${busy ? html`<span class="pending-spinner" aria-hidden="true"></span>` : html`<${SendArrow} />`}</button>
          `}
        </div>
      </div>
    </div>
    </div>
  </div>`;
}

export function DraftComposer({ draftID, draft }) {
  const connected = useStore((state) => state.connection.current);
  const capabilities = useStore((state) => state.capabilities);
  const recentLocations = useStore((state) => state.recentLocations);
  const overlayOpen = useStore((state) => Boolean(state.ui.inspector || state.ui.commandPaletteOpen || state.ui.settingsOpen || state.ui.rewind));
  const value = draft || { text: "", location: recentLocations[0]?.directory || "", attachments: [] };
  const [busy, setBusy] = useState(false);
  const [cursorPosition, setCursorPosition] = useState(() => (value.text || "").length);
  const fileInput = useRef(null);
  const promptInput = useRef(null);
  const escapePrefixAt = useRef(0);
  const update = (patch) => controller.updateDraft(draftID, patch);
  const imageUploads = useImageUploads({
    key: `draft:${draftID}`,
    readDraft: () => store.getState().drafts[draftID],
    updateDraft: update,
    upload: (file) => controller.upload(file, null),
    inputRef: promptInput,
    onCursor: setCursorPosition,
  });
  useLayoutEffect(() => {
    resizeComposerInput(promptInput.current);
  }, [value.text]);
  useEffect(() => {
    const resize = () => resizeComposerInput(promptInput.current);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useTypeToFocus({
    enabled: !busy && !overlayOpen,
    inputRef: promptInput,
    appendText: (chunk) => {
      const nextText = `${value.text || ""}${chunk}`;
      setCursorPosition(nextText.length);
      update({ text: nextText });
    },
  });
  const slashMenu = useSlashCompletions({
    text: value.text || "",
    cursorPosition,
    enabled: connected,
    allowCommands: !(value.attachments || []).length && !imageUploads.blocked,
    directory: value.location || "",
    hasSession: false,
  });
  const executeSlash = async (text) => {
    if (!store.getState().connection.current) return false;
    const result = await controller.runSlashCommand(text, {
      draftID,
      directory: value.location || "",
    });
    if (!result.handled) return false;
    slashMenu.close();
    if (result.action === "image") fileInput.current?.click();
    if (result.clear !== false) update({ text: "" });
    return true;
  };
  const chooseSlash = (item, { submit: shouldSubmit = false } = {}) => {
    const completion = applySlashCompletion(value.text || "", item, {
      appendSpace: !shouldSubmit && item.kind !== "command",
    });
    update({ text: completion.text });
    setCursorPosition(completion.cursor);
    slashMenu.close();
    requestAnimationFrame(() => {
      promptInput.current?.focus();
      promptInput.current?.setSelectionRange(completion.cursor, completion.cursor);
    });
    if (shouldSubmit) void executeSlash(completion.text).catch((error) => controller.notice(error?.message || String(error)));
  };
  const submit = async ({ background = false } = {}) => {
    if (busy || !store.getState().connection.current || imageUploads.isBlocked()) return;
    setBusy(true);
    try {
      const command = value.attachments?.length ? null : shellCommand(value.text);
      if (command) {
        await controller.runDraftShell(draftID, command);
        return;
      }
      if (!(value.attachments || []).length && await executeSlash(value.text || "")) return;
      if (!store.getState().connection.current) return;
      await controller.submitDraft(draftID, { background });
    }
    catch (error) { controller.notice(error?.message || String(error)); }
    finally { setBusy(false); }
  };
  const addFiles = imageUploads.add;
  const imageInput = useImageAttachmentInput({
    enabled: Boolean(capabilities?.features?.images && connected && !busy),
    addFiles,
  });
  const selectionControls = html`<${ModelSelectionControl} directory=${value.location} selection=${{ provider: value.provider, model: value.model, reasoningEffort: value.reasoningEffort }} onDraftChange=${(selection) => update(selection)} />`;
  return html`<div class="draft-composer-wrap">
    <div class="draft-hero"><div class="draft-hero__eyebrow">New session</div><h1>What should byoke work on?</h1><p>The session is created only when you send.</p></div>
    <div class="draft-location"><${LocationPicker} value=${value.location || ""} recentLocations=${recentLocations} onChange=${(location) => update({ location })} /></div>
    ${selectionControls}
    <div class="composer-shell-wrap">
      <${SlashCompletionMenu} items=${slashMenu.items} activeIndex=${slashMenu.activeIndex} loading=${slashMenu.loading} onChoose=${chooseSlash} />
      <div
        class=${`composer-shell composer-shell--draft ${imageInput.dragActive ? "is-image-drag-active" : ""}`}
        aria-busy=${imageUploads.items.some((item) => !item.error)}
        onDragEnter=${imageInput.onDragEnter}
        onDragOver=${imageInput.onDragOver}
        onDragLeave=${imageInput.onDragLeave}
        onDrop=${imageInput.onDrop}
      >
      ${imageInput.dragActive ? html`<div class="composer-drop-hint" aria-hidden="true"><span>Drop images to attach</span></div>` : null}
      <${ComposerImages} attachments=${value.attachments} uploads=${imageUploads} />
      <textarea ref=${promptInput} class="composer-input composer-input--draft" rows=${8} autofocus value=${value.text || ""} placeholder=${"Describe the task…"} aria-autocomplete="list" aria-controls=${slashMenu.items.length || slashMenu.loading ? "slash-completion-menu" : undefined} aria-expanded=${Boolean(slashMenu.items.length || slashMenu.loading)} aria-activedescendant=${slashMenu.items[slashMenu.activeIndex] ? `slash-completion-menu-option-${slashMenu.activeIndex}` : undefined} onInput=${(event) => {
        update({ text: event.currentTarget.value });
        setCursorPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
      }} onSelect=${(event) => setCursorPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length)} onPaste=${(event) => pasteText(event, imageInput.onPaste, (text) => update({ text }))} onKeyDown=${(event) => {
        if (event.isComposing) return;
        if (erasePaste(event, (text) => update({ text }))) return;
        if (handleSlashMenuKey(event, slashMenu, chooseSlash)) return;
        const key = event.key.toLowerCase();
        if (event.key === "Escape") {
          if (overlayOpen) return;
          escapePrefixAt.current = performance.now();
          return;
        }
        if (event.ctrlKey && !event.metaKey && key === "j") {
          event.preventDefault();
          insertTextareaText(event.currentTarget, "\n", (text) => update({ text }));
          return;
        }
        if (event.ctrlKey && !event.metaKey && key === "u") {
          event.preventDefault();
          if (imageUploads.items.length) imageUploads.remove(imageUploads.items.at(-1).id);
          else if (value.attachments?.length) imageUploads.removeAttachment(value.attachments.length - 1);
          return;
        }
        if (event.key === "Tab" && event.shiftKey) {
          event.preventDefault();
          if (connected) void controller.cycleReasoningEffort();
          return;
        }
        if (event.key === "Enter" && escapePrefixAt.current > 0 && performance.now() - escapePrefixAt.current <= 650) {
          escapePrefixAt.current = 0;
          event.preventDefault();
          insertTextareaText(event.currentTarget, "\n", (text) => update({ text }));
          return;
        }
        escapePrefixAt.current = 0;
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          const background = (event.metaKey || event.ctrlKey) && !event.altKey;
          void submit({ background });
        }
      }}></textarea>
      <div class="composer-footer">
        <div class="composer-footer__left">
          ${capabilities?.features?.images ? html`<${ImageButton} disabled=${!connected || busy} fileInput=${fileInput} />` : null}
          <input ref=${fileInput} class="visually-hidden" type="file" accept="image/*" multiple onChange=${(event) => { void addFiles([...event.currentTarget.files]); event.currentTarget.value = ""; }} />
          <span class=${`muted tiny draft-key-hint`}>↵ send · ⌘/Ctrl+↵ background · ⇧↵ newline</span>
        </div>
        <button
          class="primary composer-icon-action composer-send-button"
          aria-label=${busy ? "Starting session" : "Start session"}
          title=${busy ? "Starting session" : "Start session"}
          disabled=${busy || !connected || imageUploads.blocked || (!(value.text || "").trim() && !value.attachments?.length) || !value.location}
          onClick=${submit}
        ><${SendArrow} /></button>
      </div>
    </div>
    </div>
  </div>`;
}

function ImageButton({ disabled, fileInput }) {
  return html`<button class="quiet-button composer-image-button" type="button" title="Attach images" aria-label="Attach images" disabled=${disabled} onClick=${() => fileInput.current?.click()}><${Icon} name="image" size=${18} /></button>`;
}

function SendArrow() {
  return html`<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
    <path d="M12 19V5M6.5 10.5 12 5l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"></path>
  </svg>`;
}

/** Images go to the attachments. A long text goes in as a label. */
function pasteText(event, pasteImages, apply) {
  pasteImages(event);
  if (event.defaultPrevented) return;
  const label = foldPaste((event.clipboardData?.getData("text/plain") || "").replace(/\r\n?/g, "\n"));
  if (!label) return;
  event.preventDefault();
  insertTextareaText(event.currentTarget, label, apply);
}

function erasePaste(event, apply) {
  if (event.key !== "Backspace" || event.metaKey || event.ctrlKey || event.altKey) return false;
  const input = event.currentTarget;
  if (input.selectionStart !== input.selectionEnd) return false;
  const length = pasteLabelLength(input.value.slice(0, input.selectionStart));
  if (!length) return false;
  event.preventDefault();
  input.setSelectionRange(input.selectionStart - length, input.selectionStart);
  insertTextareaText(input, "", apply);
  return true;
}

function insertTextareaText(textarea, insertion, apply) {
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

function useImageAttachmentInput({ enabled, addFiles }) {
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);

  const onPaste = (event) => {
    const files = [...(event.clipboardData?.files || [])];
    const images = files.filter(isImageFile);
    if (!images.length) return;
    event.preventDefault();
    if (!enabled) {
      controller.notice("Image attachments are unavailable for this daemon.");
      return;
    }
    void addFiles(images);
  };
  const onDragEnter = (event) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  };
  const onDragOver = (event) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave = (event) => {
    if (dragDepth.current === 0) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };
  const onDrop = (event) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.some(isImageFile)) {
      if (files.length) controller.notice("Only image files can be attached to a prompt.");
      return;
    }
    if (!enabled) {
      controller.notice("Image attachments are unavailable for this daemon.");
      return;
    }
    void addFiles(files);
  };
  return { dragActive, onPaste, onDragEnter, onDragOver, onDragLeave, onDrop };
}

function hasFileTransfer(dataTransfer) {
  return [...(dataTransfer?.types || [])].includes("Files") || Boolean(dataTransfer?.files?.length);
}

function ContextWindowUsage({ sessionID, directory, selection, usage }) {
  const modelsMap = useStore((state) => state.models || {});
  const selectedModel = findSelectedModel(modelsMap, directory, selection?.provider, selection?.model);
  const inputTokens = firstInteger(usage?.input_tokens, usage?.inputTokens);
  const contextWindow = firstInteger(
    usage?.max_total_tokens,
    usage?.maxTotalTokens,
    selectedModel?.contextWindowTokens,
  );
  // An explicit null means there's no soft threshold. Only older snapshots need the catalog.
  const compactionLimit = Object.hasOwn(usage ?? {}, "compaction_input_tokens")
    ? usage.compaction_input_tokens
    : contextWindow === selectedModel?.contextWindowTokens ? selectedModel?.compactionInputTokens : null;
  const usesCompactionBudget = inputTokens != null && Number.isInteger(compactionLimit) && compactionLimit > 0;
  const maxTokens = usesCompactionBudget ? compactionLimit : contextWindow;
  let usagePercent = usesCompactionBudget ? Math.floor((inputTokens / compactionLimit) * 100)
    : firstInteger(usage?.usage_percent, usage?.usagePercent);
  if (usagePercent == null && inputTokens != null && maxTokens > 0) usagePercent = Math.round((inputTokens / maxTokens) * 100);
  if (usagePercent != null) usagePercent = Math.min(100, Math.max(0, usagePercent));
  const remainingPercent = usagePercent == null ? null : Math.max(0, 100 - usagePercent);
  const remainingTokens = inputTokens != null && maxTokens != null ? Math.max(0, maxTokens - inputTokens) : null;
  const className = usagePercent == null
    ? "context-usage is-unknown"
    : usagePercent >= 90
      ? "context-usage is-critical"
      : usagePercent >= 75
        ? "context-usage is-warning"
        : "context-usage";
  const tooltipID = `context-usage-${sessionID}`;
  const angle = `${(usagePercent || 0) * 3.6}deg`;
  const measured = inputTokens != null && maxTokens != null;
  const budgetName = usesCompactionBudget ? "Compaction input budget" : "Context window";
  return html`<span
    class=${className}
    role="img"
    tabindex="0"
    aria-describedby=${tooltipID}
    aria-label=${usagePercent == null ? "Context window usage unavailable" : `${budgetName} ${usagePercent}% used`}
  >
    <span class="context-usage__ring" style=${{ "--context-usage-angle": angle }} aria-hidden="true"></span>
    <span class="context-usage__label">${usagePercent == null ? "—" : `${usagePercent}%`}</span>
    <span id=${tooltipID} class="context-usage__tooltip" role="tooltip">
      ${measured
        ? html`<strong>${formatTokenCount(inputTokens)} / ${formatTokenCount(maxTokens)} tokens · ${usagePercent}% used</strong><br />${usesCompactionBudget
          ? `${remainingPercent}% remains before automatic compaction (${formatTokenCount(remainingTokens)} tokens). The full model window is ${formatTokenCount(contextWindow)} tokens.`
          : `${remainingPercent}% of the model context window remains (${formatTokenCount(remainingTokens)} tokens). Automatic compaction can happen sooner.`} This is the latest provider request's model-visible input, including instructions, compacted memory, conversation history, and tool context.`
        : html`<strong>Context usage not measured yet.</strong><br />byoke updates this ring after it measures or receives usage for a provider request.${maxTokens ? ` The selected model has a ${formatTokenCount(maxTokens)} token context window.` : ""}`}
    </span>
  </span>`;
}

function firstInteger(...values) {
  return values.find((value) => Number.isInteger(value)) ?? null;
}

function formatTokenCount(value) {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(value);
}
