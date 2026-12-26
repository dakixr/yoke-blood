import { html, useEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { currentRoute, sessionPath } from "../router/router.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { DraftComposer, SessionComposer } from "./composer.js";
import { HumanInput } from "./human-input.js";
import { QueueEditor } from "./queue.js";
import { Timeline } from "./timeline.js";
import { canSettleSession, sessionBusy } from "../components/session-eligibility.js";
import { workspaceUnavailable } from "../state/workspace/status.js";
import { WorkspaceNotice } from "./workspace-notice.js";
import { DelegatesButton } from "./delegation.js";
import { delegateTitle, firstTitle } from "./delegation-logic.js";
import { DelegateRows } from "./delegate-rows.js";
import { Icon } from "../components/icons.js";
import { ConnectionDot } from "../components/connection-dot.js";

export function MainView({ showConnectionBrand = false } = {}) {
  const newSession = useStore((state) => state.ui.newSession);
  if (newSession) return html`<${NewSessionView} showConnectionBrand=${showConnectionBrand} />`;
  return html`<${SessionView} showConnectionBrand=${showConnectionBrand} />`;
}

function ConnectionBrand() {
  return html`<div class="connection-brand"><button class="brand" type="button" title="Open sessions" onClick=${() => controller.toggleSidebar()}>byoke</button><${ConnectionDot} /></div>`;
}

function NewSessionView({ showConnectionBrand }) {
  const route = currentRoute();
  const draftID = route.name === "new" ? route.draftID : null;
  const drafts = useStore((state) => state.drafts);
  if (!draftID) return html`<main class="main-view">${showConnectionBrand ? html`<div class="connection-fallback-header"><${ConnectionBrand} /></div>` : null}<div class="content-loading">Preparing draft…</div></main>`;
  return html`<main class="main-view new-session-view">
    <div class=${`mobile-titlebar ${showConnectionBrand ? "has-connection-brand" : ""}`}><button class="icon-button mobile-only" aria-label="Open sessions" onClick=${() => controller.toggleSidebar()}>☰</button>${showConnectionBrand ? html`<${ConnectionBrand} />` : null}<span>New session</span></div>
    <${DraftComposer} draftID=${draftID} draft=${drafts[draftID]} />
  </main>`;
}

function SessionView({ showConnectionBrand = false } = {}) {
  const sessionID = useStore((state) => state.ui.selectedSessionID);
  const session = useStore((state) => sessionID ? state.sessions[sessionID] : null);
  const runtime = useStore((state) => sessionID ? state.active[sessionID] : null);
  const data = useStore((state) => sessionID ? state.sessionData[sessionID] : null);
  if (!sessionID || (data?.loadError && !data?.loaded) || !session || (data?.loading && !data?.loaded)) {
    const error = data?.loadError && !data?.loaded;
    return html`<main class="main-view">${showConnectionBrand ? html`<div class="connection-fallback-header"><${ConnectionBrand} /></div>` : null}<div class=${error ? "content-error" : "content-loading"}>${error || (!sessionID ? "Choose a session." : "Loading session…")}</div></main>`;
  }
  const attentionCount = (data?.permissions?.length || 0) + (data?.questions?.length || 0);
  return html`<main class="main-view session-view">
    <${SessionHeader} session=${session} runtime=${runtime} attentionCount=${attentionCount} showConnectionBrand=${showConnectionBrand} />
    <${WorkspaceNotice} key=${sessionID} session=${session} runtime=${runtime} />
    <${Timeline} sessionID=${sessionID} data=${data} runtime=${runtime} />
    <div class="session-bottom">
      <div class="session-bottom__inner">
        <${HumanInput} sessionID=${sessionID} permissions=${data?.permissions || []} questions=${data?.questions || []} />
        <${DelegateRows} key=${`delegates:${sessionID}`} sessionID=${sessionID} />
        <${QueueEditor} sessionID=${sessionID} queue=${data?.queue} unavailable=${Boolean(workspaceUnavailable(session, runtime))} />
        <${SessionComposer} key=${sessionID} sessionID=${sessionID} session=${session} runtime=${runtime} data=${data} attentionCount=${attentionCount} />
      </div>
    </div>
  </main>`;
}

function SessionHeader({ session, runtime, attentionCount = 0, showConnectionBrand = false }) {
  const capabilities = useStore((state) => state.capabilities);
  const connected = useStore((state) => state.connection.current);
  const inspector = useStore((state) => state.ui.inspector);
  const location = useStore((state) => state.locations[session.location.directory]);
  const delegation = useStore((state) => state.delegation[session.id]);
  const [compacting, setCompacting] = useState(false);
  const unavailable = Boolean(workspaceUnavailable(session, runtime));
  const busy = sessionBusy(runtime, delegation);
  const settleDisabled = !connected || !canSettleSession(session, runtime, delegation);
  const rename = async () => {
    const title = window.prompt("Session title", session.title || "");
    if (title === null) return;
    try { await controller.patchSession(session.id, { title }); }
    catch (error) { controller.notice(error?.message || String(error)); }
  };
  const archive = async () => {
    try { await controller.patchSession(session.id, { archived: !session.archivedAt }); }
    catch (error) { controller.notice(error?.message || String(error)); }
  };
  const compact = async () => {
    if (compacting) return;
    setCompacting(true);
    try { await controller.compact(session.id); }
    catch (error) { controller.notice(error?.message || String(error)); }
    finally { setCompacting(false); }
  };
  return html`<header class="session-header">
    <div class="session-header__identity">
      <button class="icon-button mobile-only" aria-label="Open sessions" onClick=${() => controller.toggleSidebar()}>☰</button>
      ${showConnectionBrand ? html`<${ConnectionBrand} />` : null}
      <div class="session-header__text">
        <div class="session-header__title-row"><${SessionTitle} session=${session} />${session.pinned ? html`<span class="pin-mark" title="Pinned"><${Icon} name="pin" size=${13} /></span>` : null}${attentionCount ? html`<span class="header-attention" role="status">${attentionCount} ${attentionCount === 1 ? "action" : "actions"} required</span>` : null}</div>
        <div class="session-header__location" title=${session.location.directory}>${location?.name || lastPath(session.location.directory)}${location?.git?.branch ? ` · ${location.git.branch}` : ""}${session.archivedAt ? html`<span class="session-settled-label"> · Settled</span>` : null}</div>
      </div>
    </div>
    <div class="session-header__actions">
      <${DelegatesButton} key=${session.id} sessionID=${session.id} />
      <button class="header-action desktop-session-action" title="Rename session" aria-label="Rename" disabled=${!connected} onClick=${rename}><${Icon} name="pencil" /></button>
      <button class=${`header-action desktop-session-action ${session.pinned ? "is-on" : ""}`} title=${session.pinned ? "Unpin session" : "Pin session"} aria-label=${session.pinned ? "Unpin" : "Pin"} disabled=${!connected} onClick=${() => controller.patchSession(session.id, { pinned: !session.pinned }).catch((error) => controller.notice(error?.message || String(error)))}><${Icon} name="pin" /></button>
      <${InspectMenu} capabilities=${capabilities} inspector=${inspector} />
      <button class="header-action desktop-session-action" title=${compacting ? "Compacting the conversation" : "Compact the conversation"} aria-label=${compacting ? "Compacting" : "Compact"} disabled=${unavailable || !connected || Boolean(busy) || compacting} onClick=${compact}>
        ${compacting ? html`<span class="pending-spinner" aria-hidden="true"></span>` : html`<${Icon} name="compact" />`}
      </button>
      ${capabilities?.features?.sessionArchive ? html`<button class="header-action desktop-session-action" title=${session.archivedAt ? "Unsettle session" : "Settle session"} aria-label=${session.archivedAt ? "Unsettle" : "Settle"} disabled=${settleDisabled} onClick=${archive}><${Icon} name=${session.archivedAt ? "unsettle" : "settle"} /></button>` : null}
      <details class="session-more-menu">
        <summary class="header-action" title="More" aria-label="More"><${Icon} name="more" /></summary>
        <div class="session-more-menu__popup">
          <button disabled=${!connected} onClick=${() => closeDetailsAnd(rename)}>Rename</button>
          <button disabled=${!connected} onClick=${() => closeDetailsAnd(() => controller.patchSession(session.id, { pinned: !session.pinned }).catch((error) => controller.notice(error?.message || String(error))))}>${session.pinned ? "Unpin" : "Pin"}</button>
          <button disabled=${unavailable || !connected || Boolean(busy) || compacting} onClick=${() => closeDetailsAnd(compact)}>${compacting ? "Compacting…" : "Compact"}</button>
          ${capabilities?.features?.sessionArchive ? html`<button disabled=${settleDisabled} onClick=${() => closeDetailsAnd(archive)}>${session.archivedAt ? "Unsettle" : "Settle"}</button>` : null}
        </div>
      </details>
    </div>
  </header>`;
}

function SessionTitle({ session }) {
  const task = useStore((state) => state.delegation[session.id]?.parent);
  const parentID = (task?.parentSessionID !== session.id ? task?.parentSessionID : null) || session.parentSessionID || null;
  const parent = useStore((state) => parentID ? state.sessions[parentID] : null);
  const connected = useStore((state) => state.connection.current);
  useEffect(() => {
    if (connected && parentID && !parent) {
      void controller.refreshSessionSummary(parentID).catch(() => {});
    }
  }, [parentID, Boolean(parent), connected]);
  const title = task || session.parentSessionID
    ? delegateTitle(task, session.title) : firstTitle(session.title) || "New session";
  const parentTitle = firstTitle(parent?.title, task?.parentSessionTitle, session.parentTitle) || "Untitled parent session";
  const openParent = (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void controller.selectSession(parentID);
  };
  return html`<h1 title=${parentID ? `${parentTitle} > ${title}` : title}>${parentID ? html`<a class="session-title-parent" href=${sessionPath(parentID)} onClick=${openParent}>${parentTitle}</a><span class="session-title-separator"> > </span>` : null}<span>${title}</span></h1>`;
}

function InspectMenu({ capabilities, inspector }) {
  const detailsRef = useRef(null);
  useEffect(() => {
    const closeOnOutsidePointer = (event) => {
      const details = detailsRef.current;
      if (!details?.open || details.contains(event.target)) return;
      details.open = false;
    };
    const closeOnEscape = (event) => {
      if (event.key !== "Escape" || !detailsRef.current?.open) return;
      event.preventDefault();
      detailsRef.current.open = false;
      detailsRef.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer, true);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer, true);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, []);

  const inspect = (mode) => {
    if (detailsRef.current) detailsRef.current.open = false;
    void controller.openInspector(mode);
  };
  return html`<details ref=${detailsRef} class="inspect-menu">
    <summary data-inspector-opener class=${`header-action ${inspector ? "is-active" : ""}`} title=${inspector ? `Inspect · ${inspectorLabel(inspector.mode)}` : "Inspect"} aria-label="Inspect">
      <${Icon} name="inspect" />
      <span class="menu-caret" aria-hidden="true"></span>
    </summary>
    <div class="inspect-menu__popup">
      ${capabilities?.features?.sessionTree ? html`<button onClick=${() => inspect("tree")}>Tree</button>` : null}
      ${capabilities?.features?.toolInspector ? html`<button onClick=${() => inspect("tool")}>Tool activity</button>` : null}
      ${capabilities?.features?.processInspector ? html`<button onClick=${() => inspect("process")}>Processes</button>` : null}
      <button onClick=${() => inspect("tools")}>Tools</button>
      ${capabilities?.features?.skills ? html`<button onClick=${() => inspect("skills")}>Skills</button>` : null}
      ${capabilities?.features?.mcp ? html`<button onClick=${() => inspect("mcp")}>MCP</button>` : null}
      <button onClick=${() => inspect("context")}>Context and session info</button>
    </div>
  </details>`;
}

function inspectorLabel(mode) {
  return ({ tree: "Tree", tool: "Tool", process: "Processes", tools: "Tools", skills: "Skills", mcp: "MCP", context: "Info", file: "File" })[mode] || "Open";
}

function closeDetailsAnd(action) {
  const active = document.activeElement?.closest?.("details");
  if (active) active.open = false;
  void action();
}

function lastPath(path) {
  return path?.split("/").filter(Boolean).at(-1) || path || "Unknown location";
}
