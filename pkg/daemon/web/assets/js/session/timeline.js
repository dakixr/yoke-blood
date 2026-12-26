import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { Icon } from "../components/icons.js";
import { citationSource } from "../lib/citations.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { getScroll, getScrollAnchor, setScroll, setScrollAnchor } from "../state/local-state.js";
import { pendingSubmissionLabel } from "../state/pending-submissions.js";
import { chatActivityForRuntime } from "./activity.js";
import { showCitation, showLatest } from "./cite/bridge.js";
import { highlightQuote, quoteRange } from "./cite/selection.js";
import { CiteSelection } from "./cite/toolbar.js";
import { DelegateLink, delegateTaskFromResult } from "./delegate-link.js";
import { HtmlToolArtifact } from "./inline-html.js";
import { ActivityIndicator, AssistantMessage, TimelineMessage } from "./messages.js";
import { useRewind } from "./rewind.js";
import { projectTimeline } from "./timeline-projection.js";
import { ToolLine } from "./tool-line.js";
import { toolPresentation } from "./tool-presentation.js";
import { formatTurnSummary } from "./turn-summary.js";
import { useVirtualTimeline } from "./virtual-timeline.js";

/** How long a quoted passage stays marked. */
const SHOWN_MS = 2600;
const JUMP_FRAMES = 8;

export function Timeline({ sessionID, data, runtime }) {
  const viewport = useRef(null);
  const followingRef = useRef(true);
  const restore = useRef({ sessionID: null, target: 0, complete: false });
  const scrollOwner = useRef(sessionID);
  const suppressScroll = useRef(false);
  const latestRequest = useRef(null);
  const unmark = useRef(null);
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
  const attention = { permissions: data?.permissions?.length || 0, questions: data?.questions?.length || 0 };
  // The text alone, so that news about other sessions does not draw the conversation again.
  const chatActivity = useStore((state) => chatActivityForRuntime(runtime, { entry: state.delegation[sessionID], attention, queue: data?.queue || {}, sessions: state.sessions }));
  const projection = useMemo(() => projectTimeline(data, runtime, chatActivity), [data, runtime, chatActivity]);
  const savedMessageIDs = useMemo(() => new Set(messages.map((message) => message.id)), [messages]);
  const virtual = useVirtualTimeline({
    sessionID, items: projection.items, viewport, followingRef, savedMessageIDs, hasNewerMessages: data?.hasNewerMessages,
    onAnchor: (id) => {
      if (savedMessageIDs.has(id)) controller.conversation.setAnchor?.(sessionID, followingRef.current && !data?.hasNewerMessages ? null : id);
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
    if (near) controller.conversation.setAnchor?.(sessionID, null);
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

  // Marking an earlier message stops the view from following. Cancelling may leave it at the end.
  const rewinding = rewind.active;
  useEffect(() => { if (!rewinding && restore.current.complete) onScroll(); }, [rewinding]);

  useEffect(() => showCitation.listen((citation, before) => {
    const key = citationSource(projection.items, citation, before);
    if (!key) return controller.notice("That reply is not loaded. Scroll up to load older turns.");
    followingRef.current = false;
    setFollowing(false);
    virtual.restoreAnchor({ key, offset: 60 });
    unmark.current?.();
    // The row may have been far away. It is drawn first, then its place is known.
    let frames = 0;
    const settle = () => {
      const node = viewport.current;
      const row = [...(node?.querySelectorAll(".timeline-virtual-row[data-timeline-key]") || [])].find((item) => item.dataset.timelineKey === key);
      if (!row || (frames += 1) < 4) {
        if (frames < 30 && node) requestAnimationFrame(settle);
        return;
      }
      const range = quoteRange(row.querySelector(".markdown"), citation.text);
      const rect = (range || row).getBoundingClientRect();
      const area = node.getBoundingClientRect();
      if (rect.top < area.top + 40 || rect.bottom > area.bottom - 40) node.scrollTop += rect.top - area.top - area.height * 0.3;
      const clear = highlightQuote(range);
      const timer = setTimeout(clear, SHOWN_MS);
      unmark.current = () => { clearTimeout(timer); clear(); };
    };
    requestAnimationFrame(settle);
  }));
  useEffect(() => () => unmark.current?.(), [sessionID]);
  useEffect(() => showLatest.listen(() => void jumpToLatest()));

  async function jumpToLatest() {
    if (latestRequest.current?.sessionID === sessionID) return;
    const request = { sessionID };
    latestRequest.current = request;
    try {
      if (data?.hasNewerMessages) await controller.conversation.loadLatest(sessionID);
      if (restore.current.sessionID !== sessionID) return;
      controller.conversation.setAnchor?.(sessionID, null);
      // Rows at the end are measured once they are drawn, which moves the end again.
      let frames = 0;
      const follow = () => {
        const node = viewport.current;
        if (!node || restore.current.sessionID !== sessionID) return;
        followingRef.current = true;
        node.scrollTop = node.scrollHeight;
        if ((frames += 1) < JUMP_FRAMES) requestAnimationFrame(follow);
      };
      followingRef.current = true;
      setFollowing(true);
      requestAnimationFrame(follow);
    } catch (error) {
      if (restore.current.sessionID === sessionID) controller.report(error);
    } finally {
      if (latestRequest.current === request) latestRequest.current = null;
    }
  }

  function onScroll() {
    const node = viewport.current;
    if (!node) return;
    if (suppressScroll.current) { virtual.sync(); return; }
    const near = !rewind.active && !data?.hasNewerMessages && isNearBottom(node);
    followingRef.current = near;
    setFollowing(near);
    virtual.sync();
    if (near) controller.conversation.setAnchor?.(sessionID, null);
    // Zero is also the local-state sentinel for a session with no saved position.
    setScroll(scrollOwner.current, Math.max(1, node.scrollTop));
    setScrollAnchor(scrollOwner.current, near ? null : virtual.currentAnchor());
    // Use the actual bottom here so browsing the last older rows doesn't reset the window.
    if (data?.hasNewerMessages && distanceFromBottom(node) <= 1) void jumpToLatest();
  }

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
      <${CiteSelection} sessionID=${sessionID} viewport=${viewport} disabled=${rewind.active} />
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
        await controller.conversation.loadOlder(sessionID);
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
      ${item.status === "checking" ? html`<button type="button" onClick=${() => void controller.submissions.retry(sessionID, item.id).catch(controller.report)}>Retry</button>` : null}
      ${["failed", "outcome-unknown"].includes(item.status) ? html`<button type="button" onClick=${() => controller.submissions.edit(sessionID, item.id)}>Edit</button>` : null}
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

function isNearBottom(node) {
  return distanceFromBottom(node) < 120;
}

function distanceFromBottom(node) {
  return node.scrollHeight - node.scrollTop - node.clientHeight;
}
