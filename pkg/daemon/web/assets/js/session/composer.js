import { html, useEffect, useState } from "../../vendor/htm-preact.js";
import { Icon } from "../components/icons.js";
import { citedPrompt } from "../lib/citations.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { imageUploadEntries } from "../state/image-uploads.js";
import { clearSessionComposerDraft, getSessionComposerDraft, updateSessionComposerDraft } from "../state/session-composer-drafts.js";
import { store } from "../state/store.js";
import { workspaceUnavailable } from "../state/workspace/status.js";
import { sendPrompt, showLatest } from "./cite/bridge.js";
import { useColdCompaction } from "./composer/cold-compaction.js";
import { ContextWindowUsage } from "./composer/context-usage.js";
import { useSessionComposerDraft } from "./composer/draft.js";
import { mergeRecoveredDraft } from "./composer/draft-recovery.js";
import { usePromptInput } from "./composer/prompt-input.js";
import { LocationPicker } from "./location-picker.js";
import { ModelSelectionControl } from "./model-picker.js";

/** The prompt of an open session. */
export function SessionComposer({ sessionID, session, runtime, data, attentionCount = 0 }) {
  const capabilities = useStore((state) => state.capabilities);
  const connected = useStore((state) => state.connection.current);
  const unavailable = Boolean(workspaceUnavailable(session, runtime));
  const draft = useSessionComposerDraft(sessionID);
  const [sending, setSending] = useState(false);
  const stopping = runtime?.state === "stopping";
  const running = stopping || runtime?.state === "running" || runtime?.state === "waiting_input";
  const canSteer = Boolean(capabilities?.features?.steering) && runtime?.activity !== "Compacting";
  const steers = canSteer && !stopping;
  const directory = session.location.directory;
  const uploadKey = `session:${sessionID}`;
  const updateDraft = (patch) => updateSessionComposerDraft(sessionID, patch);
  const cold = useColdCompaction({ session, idle: !running && !attentionCount, disabled: unavailable || !connected || sending });
  const prompt = usePromptInput({
    uploadKey, draft, updateDraft, sessionID, directory, running, resizable: true, locked: sending,
    readDraft: () => getSessionComposerDraft(sessionID),
    clearDraft: () => clearSessionComposerDraft(sessionID),
    enabled: connected && !unavailable,
    onEnter: () => void submit(running && !steers ? "queue" : "steer"),
    onTab: () => {
      if (!running || !prompt.hasContent) return false;
      void submit("queue");
      return true;
    },
  });
  const { text, attachments, hasContent, uploads } = prompt;
  useEffect(() => {
    if (!data?.editorHandoff) return;
    updateDraft((current) => ({ text: current.text?.length ? current.text : data.editorHandoff }));
    if (!text.length) prompt.setCursorPosition(data.editorHandoff.length);
    controller.clearEditorHandoff(sessionID);
  }, [data?.editorHandoff, sessionID]);

  async function submit(delivery) {
    if (!hasContent || sending || cold.blocked || !store.getState().connection.current || unavailable || uploads.isBlocked()) return;
    // A comment saved just now is in the draft before it is on screen.
    const citations = getSessionComposerDraft(sessionID).citations || [];
    const sent = { text, attachments: [...attachments] };
    let handedOff = false;
    setSending(true);
    try {
      if (!await prompt.runCommand(text)) {
        if (!store.getState().connection.current) return;
        // The transcript shows the prompt before the daemon answers. It must not be in both places.
        clearSessionComposerDraft(sessionID);
        handedOff = true;
        // Quoting leaves the view at what was quoted.
        if (citations.length && delivery === "steer") showLatest.call();
        await controller.submissions.submit(sessionID, { ...sent, text: citedPrompt(citations, text), delivery, coldCompaction: delivery === "steer" ? cold.choice : null });
      }
      cold.reset();
    } catch (error) {
      if (handedOff) updateDraft((current) => mergeRecoveredDraft(current, sent.text, sent.attachments, imageUploadEntries(uploadKey), citations));
      controller.report(error);
    } finally {
      setSending(false);
    }
  }
  useEffect(() => sendPrompt.listen(() => void submit(running && !steers ? "queue" : "steer")));
  const cannotSend = unavailable || !hasContent || sending || !connected || uploads.blocked;
  const stop = () => controller.interrupt(sessionID, runtime?.executionID).catch(controller.report);

  return html`<div class="composer-region">
    ${attentionCount ? html`<div class="composer-attention-note">Resolve the required ${attentionCount === 1 ? "action" : "actions"} above. You can still queue a follow-up here.</div>` : null}
    ${cold.view}
    ${prompt.view({
      placeholder: unavailable ? "Draft kept. Restore or relocate the workspace to send." : !connected ? "Reconnect to send work" : "Ask anything. @ files, $ skills, / commands, ! shell",
      footer: html`
        <div class="composer-meta-row">
          <${ContextWindowUsage} sessionID=${sessionID} directory=${directory} selection=${session.selection} usage=${data?.contextUsage ?? session.contextUsage} />
          <${ModelSelectionControl} key=${`${sessionID}:${directory}`} directory=${directory} selection=${session.selection} sessionID=${sessionID} disabled=${unavailable || !connected || running} />
        </div>
        <div class="composer-actions">
          ${running ? html`
            <button
              type="button"
              class="composer-icon-action composer-stop-button"
              aria-label=${stopping ? "Stopping current turn" : "Stop current turn"}
              title=${stopping ? "Stopping current turn" : "Stop current turn · Esc"}
              disabled=${!connected || stopping || !runtime?.executionID}
              onClick=${stop}
            ><span aria-hidden="true" class="composer-stop-button__glyph"></span></button>
            ${steers ? html`<${SendButton} label="Steer now" title="Steer now · Enter" disabled=${cannotSend} onClick=${() => submit("steer")} />` : null}
            <button
              class=${`${steers ? "secondary-action" : "primary"} composer-queue-button`}
              aria-label="Queue message"
              title="Queue message · Tab"
              disabled=${cannotSend}
              onClick=${() => submit("queue")}
            ><${Icon} name="queue" size=${18} /></button>
          ` : html`<${SendButton} label=${sending ? "Sending message" : "Send message"} title="Send · Enter" busy=${sending} disabled=${cannotSend || cold.blocked} onClick=${() => submit("steer")} />`}
        </div>`,
    })}
  </div>`;
}

/** The prompt of a session that does not exist yet. */
export function DraftComposer({ draftID, draft }) {
  const connected = useStore((state) => state.connection.current);
  const recentLocations = useStore((state) => state.recentLocations);
  const value = draft || { text: "", location: recentLocations[0]?.directory || "", attachments: [] };
  const [starting, setStarting] = useState(false);
  const update = (patch) => controller.drafts.update(draftID, patch);
  const prompt = usePromptInput({
    uploadKey: `draft:${draftID}`, draft: value, updateDraft: update, draftID, directory: value.location || "", locked: starting,
    readDraft: () => store.getState().drafts[draftID],
    clearDraft: () => update({ text: "" }),
    enabled: connected,
    onEnter: (event) => void start({ background: (event.metaKey || event.ctrlKey) && !event.altKey }),
  });

  async function start({ background = false } = {}) {
    if (starting || !store.getState().connection.current || prompt.uploads.isBlocked()) return;
    setStarting(true);
    try {
      if (await prompt.runCommand(prompt.text) || !store.getState().connection.current) return;
      await controller.drafts.submit(draftID, { background });
    } catch (error) { controller.report(error); }
    finally { setStarting(false); }
  }

  return html`<div class="draft-composer-wrap">
    <div class="draft-hero"><h1>What should byoke work on?</h1></div>
    <div class="draft-location"><${LocationPicker} value=${value.location || ""} recentLocations=${recentLocations} onChange=${(location) => update({ location })} /></div>
    ${prompt.view({
      className: "composer-shell--draft",
      inputClass: "composer-input--draft",
      rows: 6,
      autofocus: true,
      placeholder: "Describe the task. @ files, $ skills, / commands, ! shell",
      footer: html`
        <div class="composer-meta-row">
          <${ModelSelectionControl} directory=${value.location} selection=${{ provider: value.provider, model: value.model, reasoningEffort: value.reasoningEffort }} onDraftChange=${update} />
        </div>
        <${SendButton} label=${starting ? "Starting session" : "Start session"} title="Start · Enter, or ⌘/Ctrl+Enter in the background" busy=${starting}
          disabled=${starting || !connected || prompt.uploads.blocked || !prompt.hasContent || !value.location} onClick=${() => start()} />`,
    })}
  </div>`;
}

function SendButton({ label, title, busy = false, disabled, onClick }) {
  return html`<button class="primary composer-icon-action composer-send-button" aria-label=${label} title=${title} disabled=${disabled} onClick=${onClick}>
    ${busy ? html`<span class="pending-spinner" aria-hidden="true"></span>` : html`<${Icon} name="up" size=${19} />`}
  </button>`;
}
