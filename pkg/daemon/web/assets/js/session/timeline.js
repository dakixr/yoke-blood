import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { callOutcome } from "../lib/tool-outcome.js";
import { workingDuration } from "../lib/duration.js";
import { projectedMessageText } from "../lib/messages.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { getScroll, getScrollAnchor, setScroll, setScrollAnchor } from "../state/local-state.js";
import { pendingSubmissionLabel } from "../state/pending-submissions.js";
import { chatActivityForRuntime } from "./activity.js";
import { DelegateLink, delegateTaskFromResult } from "./delegate-link.js";
import { FileReferencePopup } from "./file-reference.js";
import { HtmlToolArtifact } from "./inline-html.js";
import { MessageImages } from "./image-preview.js";
import { markdownHTML, renderMarkdownMath } from "./markdown.js";
import { renderMarkdownDiagrams } from "./mermaid.js";
import { MessageActions } from "./message-copy.js";
import { formatTurnSummary } from "./turn-summary.js";
import { formatClock as formatTime } from "../lib/duration.js";
import { toolPresentation } from "./tool-presentation.js";
import { projectTimeline } from "./timeline-projection.js";
import { Icon } from "../components/icons.js";
import { useRewind } from "./rewind.js";
import { parseShellRun } from "./shell-run.js";
import { useVirtualTimeline } from "./virtual-timeline.js";

export function Timeline({ sessionID, data, runtime }) {
  const viewport = useRef(null);
  const followingRef = useRef(true);
  const restore = useRef({ sessionID: null, target: 0, complete: false });
  const scrollOwner = useRef(sessionID);
  const suppressScroll = useRef(false);
  const latestRequest = useRef(null);
  const [following, setFollowing] = useState(true);
  const messages = data?.messages || [];
  const liveTools = useMemo(
    () => Object.values(data?.liveTools || {}),
    [data?.liveTools],
  );
  const liveToolsByID = useMemo(
    () => Object.fromEntries(liveTools.map((tool) => [tool.callID, tool])),
    [liveTools],
  );
  const liveAssistantSignature = useMemo(
    () => Object.values(data?.liveAssistants || {}).map((item) => `${item.id}:${item.content}`).join("|"),
    [data?.liveAssistants],
  );
  const liveToolSignature = useMemo(
    () => liveTools.map((item) => {
      const delegated = delegateTaskFromResult(sessionID, item.name, item.status, item.result);
      return `${item.callID}:${item.status}:${delegated?.taskID || ""}:${toolPresentation(item.name, item.arguments, item.resultPreview ?? item.result, item.status).error}`;
    }).join("|"),
    [sessionID, liveTools],
  );
  const delegation = useStore((state) => state.delegation[sessionID]);
  const sessions = useStore((state) => state.sessions);
  const attention = { permissions: data?.permissions?.length || 0, questions: data?.questions?.length || 0 };
  const chatActivity = chatActivityForRuntime(runtime, { entry: delegation, attention, queue: data?.queue || {}, sessions });
  const projection = useMemo(() => projectTimeline(data, runtime, chatActivity), [data, runtime, chatActivity]);
  const savedMessageIDs = useMemo(() => new Set(messages.map((message) => message.id)), [messages]);
  const virtual = useVirtualTimeline({
    sessionID, items: projection.items, viewport, followingRef, savedMessageIDs, hasNewerMessages: data?.hasNewerMessages,
    onAnchor: (id) => {
      if (savedMessageIDs.has(id)) controller.setVisibleMessageAnchor?.(sessionID, followingRef.current && !data?.hasNewerMessages ? null : id);
    },
  });
  const rewind = useRewind({
    sessionID, items: projection.items, messages, viewport, virtual, followingRef,
    busy: ["running", "stopping", "waiting_input"].includes(runtime?.state),
    onDone: () => {
      void jumpToLatest();
      requestAnimationFrame(() => {
        const input = document.querySelector("textarea.composer-input");
        input?.focus({ preventScroll: true });
        input?.setSelectionRange(input.value.length, input.value.length);
      });
    },
  });
  const onMathRendered = useMemo(() => () => {
    const node = viewport.current;
    if (!node?.isConnected || restore.current.sessionID !== sessionID
      || !restore.current.complete || !followingRef.current || data?.hasNewerMessages) return;
    node.scrollTop = node.scrollHeight;
  }, [sessionID, data?.hasNewerMessages]);

  if (restore.current.sessionID !== sessionID) {
    restore.current = { sessionID, target: getScroll(sessionID), complete: false };
    suppressScroll.current = true;
  }

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    if (restore.current.complete || !data?.loaded) return;
    scrollOwner.current = sessionID;
    const target = restore.current.target;
    if (!virtual.restoreAnchor(getScrollAnchor(sessionID))) {
      node.scrollTop = target > 0 ? Math.min(target, Math.max(0, node.scrollHeight - node.clientHeight)) : node.scrollHeight;
    }
    const near = !data?.hasNewerMessages && isNearBottom(node);
    followingRef.current = near;
    setFollowing(near);
    if (near) controller.setVisibleMessageAnchor?.(sessionID, null);
    restore.current.complete = true;
    const frame = requestAnimationFrame(() => {
      if (scrollOwner.current === sessionID) suppressScroll.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [sessionID, data?.loaded, messages.length]);

  useEffect(() => {
    const node = viewport.current;
    if (!node || !followingRef.current || !restore.current.complete || data?.hasNewerMessages) return;
    const frame = requestAnimationFrame(() => {
      if (restore.current.sessionID !== sessionID || !followingRef.current) return;
      node.scrollTop = node.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [sessionID, messages.length, data?.failedPrompts, data?.livePrompt?.id, liveAssistantSignature, liveToolSignature, runtime?.state, runtime?.startedAt, chatActivity, following, data?.pendingSubmissions, data?.hasNewerMessages]);

  async function jumpToLatest() {
    if (latestRequest.current?.sessionID === sessionID) return;
    const request = { sessionID };
    latestRequest.current = request;
    try {
      if (data?.hasNewerMessages) await controller.loadLatestMessages(sessionID);
      if (restore.current.sessionID !== sessionID) return;
      followingRef.current = true;
      setFollowing(true);
      controller.setVisibleMessageAnchor?.(sessionID, null);
      requestAnimationFrame(() => {
        const node = viewport.current;
        if (node && restore.current.sessionID === sessionID && followingRef.current) node.scrollTop = node.scrollHeight;
      });
    } catch (error) {
      if (restore.current.sessionID === sessionID) controller.notice(error?.message || String(error));
    } finally {
      if (latestRequest.current === request) latestRequest.current = null;
    }
  }

  const onScroll = () => {
    const node = viewport.current;
    if (!node) return;
    if (suppressScroll.current) { virtual.sync(); return; }
    const near = !rewind.active && !data?.hasNewerMessages && isNearBottom(node);
    followingRef.current = near;
    setFollowing(near);
    virtual.sync();
    if (near) controller.setVisibleMessageAnchor?.(sessionID, null);
    // Zero is also the local-state sentinel for a session with no saved position.
    setScroll(scrollOwner.current, Math.max(1, node.scrollTop));
    setScrollAnchor(scrollOwner.current, near ? null : virtual.currentAnchor());
    // Use the actual bottom here so browsing the last older rows doesn't reset the window.
    if (data?.hasNewerMessages && distanceFromBottom(node) <= 1) void jumpToLatest();
  };

  return html`
    <div class=${`timeline-wrap ${rewind.active ? "is-rewinding" : ""}`}>
      <div class="timeline" ref=${viewport} onScroll=${onScroll} onFocusIn=${virtual.focus} onFocusOut=${virtual.blur} ...${rewind.handlers} aria-label="Conversation timeline">
        <div class="timeline__inner">
          ${data?.loaded && data.messageCursor ? html`<${OlderTurns} key=${JSON.stringify([sessionID, data.messageCursor])}
            sessionID=${sessionID} viewport=${viewport} loading=${data.loadingOlder} />` : null}
          <div ref=${virtual.list} class=${virtual.virtual ? "timeline-virtual" : ""}>
            ${projection.items.length ? renderVirtualRows(virtual, projection, sessionID, liveToolsByID, onMathRendered, rewind)
              : html`<div class="timeline-empty">This session has no messages yet.</div>`}
          </div>
          ${data?.lastError ? html`<div class="timeline-error" role="status">${data.lastError}</div>` : null}
        </div>
        ${rewind.marker}
      </div>
      ${rewind.hint}
      ${!rewind.active && (!following || data?.hasNewerMessages) ? html`<button class="jump-latest" title="Jump to latest" aria-label="Jump to latest" onClick=${jumpToLatest}><${Icon} name="down" /></button>` : null}
    </div>
  `;
}

function OlderTurns({ sessionID, viewport, loading }) {
  const sentinel = useRef(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        await controller.loadOlderMessages(sessionID);
      } catch {
        if (active) setFailed(true);
      }
    };
    let observer;
    if (attempt) void load();
    else {
      observer = new IntersectionObserver((entries) => {
        if (!active || !entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void load();
      }, { root: viewport.current, rootMargin: "200px 0px 0px 0px" });
      observer.observe(sentinel.current);
    }
    return () => { active = false; observer?.disconnect(); };
  }, [sessionID, viewport, attempt]);

  return html`<div class="timeline-page-loader" ref=${sentinel}>
    ${loading ? html`<span role="status">Loading older turns…</span>` : failed ? html`
      <span role="status">Could not load older turns.</span>
      <button type="button" class="quiet-button" onClick=${() => {
        setFailed(false);
        setAttempt((value) => value + 1);
      }}>Retry</button>` : null}
  </div>`;
}

function renderVirtualRows(virtual, projection, sessionID, liveToolsByID, onMathRendered, rewind) {
  const rows = [];
  let previous = 0;
  for (const index of virtual.indices) {
    const item = projection.items[index];
    const gap = virtual.offsets[index] - virtual.offsets[previous];
    if (gap > 0) rows.push(html`<div key=${`gap:${item.key}`} class="timeline-spacer" aria-hidden="true" style=${{ height: `${gap}px` }}></div>`);
    rows.push(html`<div key=${item.key} class=${`timeline-virtual-row ${rewind.rowClass(index)}`} style=${rewind.rowStyle(index)} data-timeline-key=${item.key}>
      <${TimelineEntry} sessionID=${sessionID} item=${item} projection=${projection} liveToolsByID=${liveToolsByID} onMathRendered=${onMathRendered} />
    </div>`);
    previous = index + 1;
  }
  const gap = virtual.offsets[projection.items.length] - virtual.offsets[previous];
  if (gap > 0) rows.push(html`<div key="gap:end" class="timeline-spacer" aria-hidden="true" style=${{ height: `${gap}px` }}></div>`);
  return rows;
}

function SubmissionStatus({ sessionID, item }) {
  const label = pendingSubmissionLabel(item);
  return label ? html`<div class="pending-submission__status" role="status">
      <span title=${item.error || undefined}>${label}</span>
      ${item.status === "checking" ? html`<button type="button" onClick=${() => void controller.retryPendingPrompt(sessionID, item.id).catch((error) => controller.notice(error?.message || String(error)))}>Retry</button>` : null}
      ${["failed", "outcome-unknown"].includes(item.status) ? html`<button type="button" onClick=${() => controller.editFailedSubmission(sessionID, item.id)}>Edit</button>` : null}
    </div>` : null;
}

function TimelineEntry({ sessionID, item, projection, liveToolsByID, onMathRendered }) {
  const summary = item.summary || item.message?.turnSummary;
  const user = item.kind === "message" && item.message.type === "user";
  const calls = item.message?.toolCalls || [];
  const dependencies = calls.flatMap((call) => [liveToolsByID[call.id], projection.toolResults.get(call.id)]);
  const body = useMemo(() => {
    if (item.kind === "message") return html`<${TimelineMessage} sessionID=${sessionID} message=${item.message} persisted=${item.persisted} liveToolsByID=${liveToolsByID} toolNames=${projection.toolNames} toolResults=${projection.toolResults} showAssistantMetadata=${item.showAssistantMetadata} onMathRendered=${onMathRendered} />`;
    if (["assistant", "tool"].includes(item.kind)) return renderLiveItem(item, sessionID, item.showAssistantMetadata, onMathRendered);
    if (item.kind === "activity") return html`<${ActivityIndicator} startedAt=${item.runtime?.startedAt} activity=${item.activity} waiting=${!item.runtime?.state || item.runtime.state === "idle"} />`;
    if (item.kind === "loading") return html`<div class="control-line" role="status"><span>Loading prompt...</span></div>`;
    if (item.kind === "partial") return html`<div class="control-line" role="status"><span>Earlier messages are not loaded.</span></div>`;
    return null;
  }, [sessionID, item.kind, item.message, item.persisted, item.value, item.showAssistantMetadata, item.runtime?.startedAt, item.runtime?.state, item.activity, onMathRendered, projection.toolNames.has(item.message?.callID), ...dependencies]);
  const formattedSummary = formatTurnSummary(summary);
  return html`<div data-timeline-key=${item.key} style=${item.batchSpacing != null ? { marginBottom: `${item.batchSpacing}px` } : undefined} class=${`timeline-entry timeline-entry--${user ? "user" : item.kind} ${item.compact ? "is-compact" : ""}`}>
    ${body}
    ${item.submission ? html`<${SubmissionStatus} sessionID=${sessionID} item=${item.submission} />` : null}
    ${formattedSummary ? html`<div class="turn-summary"><span>${formattedSummary}</span></div>` : null}
  </div>`;
}

function renderLiveItem(item, sessionID, showMetadata, onMathRendered) {
  if (item.kind === "assistant") return item.value.content ? html`
    <div key=${item.value.id}>
      <${AssistantMessage} sessionID=${sessionID} message=${{ id: item.value.id, phase: item.value.phase, timeCreated: item.value.timeCreated, content: [{ type: "text", text: item.value.content }] }} showMetadata=${showMetadata} onMathRendered=${onMathRendered} live />
      ${item.value.interrupted ? html`<div class="control-line">Interrupted activity, not saved in the conversation</div>` : null}
    </div>` : null;
  return html`<div key=${item.value.callID} class="tool-call-item delegate-tool--live">
    <${ToolLine} callID=${item.value.callID} name=${item.value.name} arguments=${item.value.arguments} result=${item.value.resultPreview ?? item.value.result} status=${item.value.status} sessionID=${sessionID} live />
    <${DelegateLink} sessionID=${sessionID} toolName=${item.value.name} status=${item.value.status} result=${item.value.result} />
    <${HtmlToolArtifact} sessionID=${sessionID} callID=${item.value.callID} toolName=${item.value.name} status=${item.value.status} result=${item.value.result} />
  </div>`;
}

function ActivityIndicator({ startedAt, activity, waiting = false }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (waiting) return;
    const id = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(id);
  }, [startedAt, waiting]);
  const duration = workingDuration(startedAt).replace("Working ", "");
  return html`
    <div class=${`chat-working ${waiting ? "chat-working--waiting" : ""}`} role="status" aria-label=${`Assistant status: ${activity}`}>
      <span class="chat-working__mark" aria-hidden="true"></span>
      <span class="chat-working__label">${activity}</span>
      ${!waiting ? html`<span class="chat-working__duration" aria-hidden="true">${duration}</span>` : null}
    </div>
  `;
}

function TimelineMessage({ sessionID, message, persisted, liveToolsByID, toolNames, toolResults, showAssistantMetadata = false, onMathRendered }) {
  let body = null;
  const entryID = persisted ? message.id : null;
  if (message.type === "user") body = html`<${UserMessage} sessionID=${sessionID} message=${message} entryID=${entryID} />`;
  else if (message.type === "assistant") body = html`<${AssistantMessage} sessionID=${sessionID} message=${message} entryID=${entryID} liveToolsByID=${liveToolsByID} toolResults=${toolResults} showMetadata=${showAssistantMetadata} onMathRendered=${onMathRendered} />`;
  else if (message.type === "tool" && !toolNames.has(message.callID)) body = html`<${ToolMessage} sessionID=${sessionID} message=${message} toolName=${toolNames.get(message.callID) || null} />`;
  else if (message.type !== "tool") body = message.control === "interrupted"
    ? html`<div class="turn-interruption" role="status">${message.text || "Previous turn interrupted"}</div>`
    : html`<div class="control-line"><span>${message.control || "Control"}</span>${message.text ? html`<span>${message.text}</span>` : null}</div>`;
  return body;
}

function UserMessage({ sessionID, message, entryID }) {
  if (message.notification === "delegate_completion") {
    return html`<div class="control-line" role="status"><span>Delegates</span><span>Delegate results available</span></div>`;
  }
  const run = parseShellRun(projectedMessageText(message));
  if (run) return html`<article class="turn turn--user turn--shell">
    <div class="turn__rail"><span class="turn__label">You</span><time>${formatTime(message.timeCreated)}</time></div>
    <div class="shell-run">
      <code class="shell-run__command">! ${run.command}</code>
      ${run.output ? html`<pre class="shell-run__output">${run.output}</pre>` : null}
      ${run.status ? html`<span class="shell-run__status">${run.status}</span>` : null}
    </div>
  </article>`;
  return html`<article class="turn turn--user">
    <div class="turn__rail"><span class="turn__label">You</span><time>${formatTime(message.timeCreated)}</time></div>
    <div class="turn__copy-area">
      <div class="turn__body user-content">
        ${message.content?.filter((part) => part.type === "text").map((part, index) => html`
          <div key=${index} class="plain-text">${part.text}</div>`)}
        <${MessageImages} images=${(message.content || []).filter((part) => part.type === "image")} sessionID=${sessionID} entryID=${entryID} />
      </div>
      <${MessageActions} text=${projectedMessageText(message)} sessionID=${sessionID} entryID=${entryID} prompt />
    </div>
  </article>`;
}

function AssistantMessage({ sessionID = null, message, entryID, liveToolsByID = {}, toolResults = new Map(), showMetadata = false, onMathRendered, live = false }) {
  const text = useMemo(() => projectedMessageText(message), [message]);
  const renderedText = useMemo(() => text ? markdownHTML(text, { fileActions: true }) : "", [text]);
  const images = useMemo(
    () => (message.content || []).filter((part) => part.type === "image"),
    [message],
  );
  const commentary = message.phase === "commentary" || Boolean(!message.phase && message.toolCalls?.length && text);
  const phase = commentary ? "Commentary" : "Assistant";
  const toolOnly = Boolean(message.toolCalls?.length && !text.trim() && !images.length);
  const content = html`
    ${text ? html`<${MarkdownContent} sessionID=${sessionID} renderedText=${renderedText} onMathRendered=${onMathRendered} streaming=${live} />` : null}
    <${MessageImages} images=${images} sessionID=${sessionID} entryID=${entryID} />
  `;
  return html`<article class=${`turn turn--assistant ${commentary ? "is-commentary" : ""} ${toolOnly ? "is-tool-only" : ""}`}>
    ${showMetadata ? html`<div class="turn__rail"><span class="turn__label">${phase}</span>${message.timeCreated ? html`<time>${formatTime(message.timeCreated)}</time>` : null}</div>` : null}
    <div class="turn__body assistant-content">
      ${!live && !commentary && (text.trim() || images.length) ? html`<div class="turn__copy-area">
        ${content}
        <${MessageActions} text=${text} sessionID=${sessionID} entryID=${entryID} />
      </div>` : content}
      ${message.toolCalls?.length ? html`<div class="tool-call-list">
        ${message.toolCalls.map((call) => {
          const live = liveToolsByID[call.id] || null;
          const result = toolResults.get(call.id) || null;
          const status = result
            ? callOutcome({ toolName: call.name, status: "completed", result: result.result }).state
            : live?.status || "pending";
          return html`<div key=${call.id} class="tool-call-item">
            <${ToolLine} callID=${call.id} name=${call.name} arguments=${call.arguments} result=${result ? result.result : live?.resultPreview ?? live?.result} status=${status} sessionID=${sessionID} />
            <${DelegateLink} sessionID=${sessionID} toolName=${call.name} status=${status} result=${result ? result.result : live?.result} />
            <${HtmlToolArtifact} sessionID=${sessionID} callID=${call.id} toolName=${call.name} status=${status} result=${result ? result.result : live?.result} />
          </div>`;
        })}
      </div>` : null}
    </div>
  </article>`;
}

function MarkdownContent({ sessionID, renderedText, onMathRendered, streaming }) {
  const root = useRef(null);
  const directory = useStore((state) => state.sessions[sessionID]?.location?.directory);
  const [file, setFile] = useState(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, onRendered: onMathRendered };
    void renderMarkdownMath(root.current, options);
    if (!streaming) void renderMarkdownDiagrams(root.current, options);
    return () => controller.abort();
  }, [sessionID, renderedText, onMathRendered, streaming]);
  return html`<div ref=${root} class="markdown" onClick=${(event) => {
    const trigger = event.target.closest("button.chat-file-reference[data-file-reference]");
    if (trigger) setFile(file?.trigger === trigger ? null : { path: trigger.dataset.fileReference, trigger, sessionID });
  }} dangerouslySetInnerHTML=${{ __html: renderedText }}></div>
  ${file && file.sessionID === sessionID ? html`<${FileReferencePopup} key=${file.path} path=${file.path} directory=${directory} trigger=${file.trigger}
    onClose=${() => setFile((current) => current === file ? null : current)} />` : null}`;
}

function ToolMessage({ sessionID, message, toolName = null }) {
  const status = callOutcome({ toolName, status: "completed", result: message.result }).state;
  return html`<div class="tool-result-row">
    <${ToolLine} callID=${message.callID} name=${toolName} result=${message.result} status=${status} sessionID=${sessionID} />
  </div>`;
}

function ToolLine({ sessionID, callID, name, arguments: rawArguments, result, status, live = false }) {
  const sessions = useStore((state) => state.sessions);
  const entry = useStore((state) => state.delegation[sessionID]);
  const tasks = [...(entry?.activeTasks || []), ...(entry?.tasks || []), entry?.parent];
  const presentation = toolPresentation(name, rawArguments, result, status, { sessions, tasks });
  const label = [presentation.name, presentation.target, toolStatusLabel(status), presentation.error, "Open tool details"].filter(Boolean).join(" · ");
  return html`<button type="button" data-tool-call-id=${callID} class=${`tool-line tool-line--${status} ${live ? "tool-line--live" : ""}`} aria-label=${label} title=${label} onClick=${() => sessionID && callID && controller.openInspector("tool", { callID })}>
    <span class="tool-line__glyph" aria-hidden="true">${toolGlyph(status)}</span>
    <span class="tool-line__name">${presentation.name}</span>
    <code class="tool-line__target">${presentation.target}</code>
    ${presentation.error ? html`<span class="tool-line__summary">${presentation.error}</span>` : null}
    <span class="tool-line__details" aria-hidden="true">›</span>
  </button>`;
}

function toolStatusLabel(status) {
  if (status === "pending") return "queued";
  if (status === "running") return "working";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  return "done";
}

function toolGlyph(status) {
  if (status === "pending" || status === "running") return "↳";
  if (status === "failed") return "×";
  if (status === "cancelled") return "·";
  return "✓";
}

function isNearBottom(node) {
  return distanceFromBottom(node) < 120;
}

function distanceFromBottom(node) {
  return node.scrollHeight - node.scrollTop - node.clientHeight;
}
