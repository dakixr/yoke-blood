import { Icon } from "./icons.js";
import { html, useEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { formatDateTime, workingDuration, shortAge } from "../lib/duration.js";
import { currentRoute, draftPath, navigate } from "../router/router.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { sidebarSessionGroups } from "../state/session-order.js";
import { SessionContextMenu } from "./session-context-menu.js";
import { sessionStatusDescriptor } from "./sidebar-status.js";
import { ConnectionDot } from "./connection-dot.js";
import { canSettleSession } from "./session-eligibility.js";
import { activeDelegates, childTaskIndex, isDelegatedSession } from "../session/delegation-logic.js";

export function Sidebar({ peeking = false, onPointerEnter = null, onPointerLeave = null, onTransientClose = null }) {
  const open = useStore((state) => state.ui.sidebarOpen);
  const settingsOpen = useStore((state) => state.ui.settingsOpen);
  const sessions = useStore((state) => state.sessions);
  const order = useStore((state) => state.sessionOrder);
  const archivedOrder = useStore((state) => state.archivedOrder);
  const archivedTotal = useStore((state) => state.archivedTotal);
  const archivedCursor = useStore((state) => state.archivedCursor);
  const sessionCursor = useStore((state) => state.sessionsCursor);
  const active = useStore((state) => state.active);
  const attention = useStore((state) => state.attention);
  const selectedID = useStore((state) => state.ui.selectedSessionID);
  const done = useStore((state) => state.ui.doneUnreviewed);
  const drafts = useStore((state) => state.drafts);
  const locations = useStore((state) => state.locations);
  const search = useStore((state) => state.ui.search);
  const searchResults = useStore((state) => state.ui.searchResults);
  const searching = useStore((state) => state.ui.searching);
  const capabilities = useStore((state) => state.capabilities);
  const connection = useStore((state) => state.connection);
  const settledOpen = useStore((state) => state.ui.sidebarSettledOpen);
  const projectScope = useStore((state) => state.ui.sidebarProjectScope);
  const setSettledOpen = (value) => controller.setSidebarView({ sidebarSettledOpen: value });
  const setProjectScope = (value) => controller.setSidebarView({ sidebarProjectScope: value });
  const [scopedSettledTotal, setScopedSettledTotal] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const scrollRef = useRef(null);
  const closeDetails = () => scrollRef.current?.querySelector(".session-details:popover-open")?.hidePopover();
  useEffect(() => {
    if (!open && !peeking) closeDetails();
  }, [open, peeking]);
  useEffect(() => {
    const onEscape = (event) => {
      if (event.key !== "Escape" || !scrollRef.current?.querySelector(".session-details:popover-open")) return;
      closeDetails();
      event.stopPropagation();
      event.preventDefault();
    };
    document.addEventListener("keydown", onEscape, true);
    window.addEventListener("resize", closeDetails);
    return () => {
      document.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("resize", closeDetails);
    };
  }, []);
  const route = currentRoute();
  const selectedDraftID = route.name === "new" ? route.draftID : null;
  const connected = connection.current;
  const browser = globalThis.navigator;
  const isMac = /^Mac/i.test(browser?.userAgentData?.platform || browser?.platform || "");
  const delegation = useStore((state) => state.delegation);
  const childTasks = useMemo(() => childTaskIndex(delegation, sessions), [delegation, sessions]);
  const groups = sidebarSessionGroups({ sessions, sessionOrder: order, archivedOrder, delegation,
    ui: { selectedSessionID: selectedID, sidebarProjectScope: projectScope, search, searchResults } }, childTasks);
  const sidebarSelectedID = groups.selectedID;
  const isSidebarSession = (session) => session && !isDelegatedSession(session.id, childTasks);
  const visibleIDs = groups.search ?? [...groups.pinned, ...groups.inbox,
    ...(settledOpen ? groups.archived : [])];
  const visibleSignature = JSON.stringify(visibleIDs);
  useEffect(() => {
    if (connected) {
      void controller.delegation.loadVisible();
      void controller.resolveVisibleLocations();
    }
  }, [connected, selectedID, visibleSignature]);

  const meaningfulDrafts = useMemo(
    () => Object.values(drafts)
      .filter((draft) => (draft.text || "").trim() || draft.attachments?.length)
      .sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || ""))),
    [drafts],
  );
  const projects = useMemo(
    () => projectOptions(order.map((id) => sessions[id]).filter(isSidebarSession), meaningfulDrafts, locations),
    [order, sessions, meaningfulDrafts, locations, childTasks],
  );
  useEffect(() => {
    if (projectScope && !projects.some((project) => project.directory === projectScope)) setProjectScope("");
  }, [projectScope, projects]);
  const matchesScope = (item) => !projectScope || item?.location?.directory === projectScope || item?.location === projectScope;
  const pinned = groups.pinned.map((id) => sessions[id]);
  const inbox = groups.inbox.map((id) => sessions[id]);
  const scopedDrafts = meaningfulDrafts.filter((draft) => matchesScope(draft));
  const scopedArchived = groups.archived.map((id) => sessions[id]);
  // Optimistic moves update rows before the server's total arrives.
  const settledTotal = Math.max(projectScope ? (scopedSettledTotal ?? scopedArchived.length) : archivedTotal, scopedArchived.length);
  useEffect(() => {
    if (!projectScope) {
      setScopedSettledTotal(null);
      return undefined;
    }
    let cancelled = false;
    setScopedSettledTotal(null);
    void controller.countSessions({ directory: projectScope, archived: true })
      .then((total) => {
        if (!cancelled) setScopedSettledTotal(total);
      })
      .catch(() => {
        if (!cancelled) setScopedSettledTotal(scopedArchived.length);
      });
    return () => { cancelled = true; };
  }, [projectScope, archivedTotal]);
  const visibleSearch = groups.search?.map((id) => sessions[id]) ?? null;
  // Rows keep this function, so it must not change between renders.
  const openSessionMenu = useMemo(() => (event, session) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setContextMenu({
      sessionID: session.id,
      x: Number.isFinite(event.clientX) && event.clientX > 0 ? event.clientX : rect.left + 24,
      y: Number.isFinite(event.clientY) && event.clientY > 0 ? event.clientY : rect.top + 24,
    });
  }, []);

  // A click changes two rows. Drawing the others again is most of the work in a long list.
  const drawn = useRef(new Map());
  const minute = Math.floor(Date.now() / 60000);
  const row = (session, { pinned = false, settled = false, outsideScope = false } = {}) => {
    const props = {
      session, active: active[session.id], attention: attention[session.id], selected: sidebarSelectedID === session.id, done: done[session.id],
      location: locations[session.location?.directory || ""], pinned, settled, outsideScope,
      settleSupported: capabilities?.features?.sessionArchive, connected, onOpenMenu: openSessionMenu, minute,
    };
    const known = drawn.current.get(session.id);
    if (known && Object.keys(props).every((name) => known.props[name] === props[name])) return known.node;
    const node = html`<${SessionRow} key=${session.id} ...${props} />`;
    drawn.current.set(session.id, { props, node });
    if (drawn.current.size > 1000) drawn.current.delete(drawn.current.keys().next().value);
    return node;
  };

  return html`
    <aside
      class=${`sidebar ${open ? "is-open" : ""} ${peeking ? "is-peeking" : ""}`}
      aria-label="Sessions"
      onPointerEnter=${onPointerEnter}
      onPointerLeave=${onPointerLeave}
    >
      <div class="sidebar__top">
        <div class="brand-row">
          <button class="icon-button mobile-only" aria-label="Close sessions" onClick=${() => peeking ? onTransientClose?.() : controller.toggleSidebar()}>×</button>
          <button class="brand" type="button" title="New session" onClick=${() => controller.createDraft()}>byoke</button>
          ${open || peeking ? html`<${ConnectionDot} />` : null}
        </div>
        <div class="sidebar-inbox-toolbar">
          <label class="sidebar-search">
            <${Icon} name="search" />
            <input
              type="search"
              value=${search}
              placeholder="Search"
              aria-label="Search sessions"
              onInput=${(event) => controller.searchSessions(event.currentTarget.value)}
            />
            ${searching ? html`<span class="muted tiny">…</span>` : null}
          </label>
          <button class="new-session-button" aria-label="New session" title="New session" onClick=${() => controller.createDraft()}><${Icon} name="compose" size=${18} /></button>
        </div>
        <label class="sidebar-project-filter">
          <select aria-label="Filter sessions by project" value=${projectScope} onChange=${(event) => setProjectScope(event.currentTarget.value)}>
            <option value="">All projects</option>
            ${projects.map((project) => html`<option value=${project.directory}>${project.name}</option>`)}
          </select>
        </label>
      </div>
      <div ref=${scrollRef} class="sidebar__scroll" onScroll=${closeDetails}>
        ${visibleSearch ? html`
          <div class="inbox-list" role="list" aria-label="Search results">
            ${visibleSearch.length ? visibleSearch.map((session) => row(session)) : html`<div class="sidebar-empty">No sessions found</div>`}
          </div>
        ` : html`
          <div class="inbox-list" role="list">
            ${scopedDrafts.map((draft) => html`<${DraftRow} key=${draft.id} draft=${draft} location=${locations[draft.location]} selected=${selectedDraftID === draft.id} />`)}
            ${pinned.map((session) => row(session, { pinned: true, outsideScope: Boolean(projectScope && !matchesScope(session)) }))}
            ${pinned.length && inbox.length ? html`<div class="pinned-divider" aria-hidden="true"></div>` : null}
            ${inbox.map((session) => row(session, { outsideScope: Boolean(projectScope && !matchesScope(session)) }))}
            ${sessionCursor ? html`<${OlderSessions} cursor=${sessionCursor} scrollRef=${scrollRef} enabled=${connected && (open || peeking)} />` : null}
            ${!scopedDrafts.length && !pinned.length && !inbox.length ? html`<div class="sidebar-empty">No sessions yet</div>` : null}
          </div>
          ${settledTotal > 0 ? html`
            <section class="settled-shelf">
              <button class="section-toggle" aria-expanded=${settledOpen} onClick=${() => setSettledOpen(!settledOpen)}>
                <span>Settled (${settledTotal})</span>
                <span class="section-toggle__line" aria-hidden="true"></span>
                <svg class=${`section-toggle__chevron ${settledOpen ? "is-open" : ""}`} aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path></svg>
              </button>
              ${settledOpen ? scopedArchived.map((session) => row(session, { settled: true })) : null}
              ${settledOpen && archivedCursor ? html`<button class="sidebar-more" onClick=${() => controller.loadMoreSessions(true)}>＋ Show more settled</button>` : null}
            </section>
          ` : null}
        `}
      </div>
      <div class="sidebar__footer">
        <button class="quiet-button" aria-keyshortcuts=${isMac ? "Meta+K" : "Control+K"} onClick=${() => controller.togglePalette(true)}>Command palette <kbd aria-hidden="true">${isMac ? "⌘K" : "Ctrl+K"}</kbd></button>
        <button class="icon-button sidebar-settings" aria-label="Settings" title="Settings" aria-haspopup="dialog" aria-expanded=${settingsOpen} data-settings-opener onClick=${() => controller.toggleSettings(true)}>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m9 3-.7 2.3-2.1 1.2-2.3-.5-2 3.5 1.6 1.8v2.4l-1.6 1.8 2 3.5 2.3-.5 2.1 1.2L9 22h4l.7-2.3 2.1-1.2 2.3.5 2-3.5-1.6-1.8v-2.4l1.6-1.8-2-3.5-2.3.5-2.1-1.2L13 3Z"></path><circle cx="11" cy="12.5" r="3"></circle></svg>
        </button>
      </div>
      ${contextMenu && isSidebarSession(sessions[contextMenu.sessionID]) ? html`
        <${SessionContextMenu}
          session=${sessions[contextMenu.sessionID]}
          location=${locations[sessions[contextMenu.sessionID].location?.directory || ""]}
          runtime=${active[contextMenu.sessionID]}
          capabilities=${capabilities}
          position=${contextMenu}
          onClose=${() => setContextMenu(null)}
        />
      ` : null}
      <${SidebarResizeHandle} />
    </aside>
  `;
}

function OlderSessions({ cursor, scrollRef, enabled }) {
  const sentinel = useRef(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setLoading(false);
    setError(null);
    if (!enabled) return;
    let owned = true;
    let started = false;
    const observer = new IntersectionObserver((entries) => {
      if (started || !entries.some((entry) => entry.isIntersecting)) return;
      started = true;
      observer.disconnect();
      setLoading(true);
      void controller.loadMoreSessions(false)
        .catch((failure) => { if (owned) setError(failure?.message || String(failure)); })
        .finally(() => { if (owned) setLoading(false); });
    }, { root: scrollRef.current, rootMargin: "0px 0px 200px 0px" });
    observer.observe(sentinel.current);
    return () => { owned = false; observer.disconnect(); };
  }, [cursor, enabled, attempt]);
  return html`<div ref=${sentinel} class="sidebar-page-loader" aria-busy=${loading}>
    ${loading ? html`<p role="status">Loading sessions...</p>` : null}
    ${error ? html`<p role="alert">${error}</p><button class="quiet-button" onClick=${() => setAttempt((value) => value + 1)}>Try again</button>` : null}
  </div>`;
}

function SessionRow({ session, active, attention, selected, done, location, pinned = false, settled = false, outsideScope = false, settleSupported = false, connected = true, onOpenMenu }) {
  const delegation = useStore((state) => state.delegation[session.id]);
  const waiting = activeDelegates(delegation).length > 0;
  // Only the names of waiting delegates need the other sessions.
  const sessions = useStore((state) => waiting ? state.sessions : null);
  const directory = session.location?.directory || "";
  const projectName = location?.name || compactPath(directory);
  const title = session.title || "New session";
  const details = useSessionDetails(session.id);
  const popup = html`<div ...${details.popup} class="session-details" role="tooltip" popover="auto">
    <dl>
      <dt>Folder</dt><dd>${directory || "Unknown"}</dd>
      <dt>Model</dt><dd>${session.selection?.model || "Not set"}</dd>
      <dt>Branch</dt><dd>${location?.git?.branch || "Unavailable"}</dd>
    </dl>
    ${outsideScope ? html`<span class="session-details__scope">Outside the project filter</span>` : null}
  </div>`;
  const isSettled = Boolean(session.archivedAt);
  const ageTime = isSettled ? session.archivedAt : session.time?.lastUserMessage || session.time?.created || session.time?.updated;
  const age = shortAge(ageTime);
  const attentionCount = (attention?.permissions || 0) + (attention?.questions || 0);
  const working = active?.state === "running" && attentionCount === 0;
  const status = sessionStatusDescriptor({ runtime: active, attention, done, queue: session.queue, age, delegation, sessions });
  const delegateCount = activeDelegates(delegation).length;
  const delegateBadge = delegateCount ? html`<span class="session-delegate-count" title=${`${delegateCount} active ${delegateCount === 1 ? "delegate" : "delegates"}`} aria-label=${`${delegateCount} active ${delegateCount === 1 ? "delegate" : "delegates"}`}><${Icon} name="robot" size=${13} />${delegateCount}</span>` : null;
  const quickSettle = Boolean(settleSupported && canSettleSession(session, active, delegation));
  const ageKind = isSettled ? "Settled" : session.time?.lastUserMessage ? "Last message" : "Session created";
  const ageTitle = ageTime ? `${ageKind}: ${formatDateTime(ageTime)}` : "";
  const select = () => { details.close(); controller.selectSession(session.id); };
  const openMenu = (event) => { details.close(); onOpenMenu?.(event, session); };
  const menuKeys = (event) => {
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) openMenu(event);
  };
  if (settled) {
    return html`
      <div class=${`session-card-wrap session-card-wrap--slim ${quickSettle ? "has-quick-action" : ""}`}>
      <button ...${details.trigger} class=${`session-row session-row--slim is-settled ${selected ? "is-selected" : ""}`} aria-current=${selected ? "page" : undefined} onClick=${select} onContextMenu=${openMenu} onKeyDown=${menuKeys}>
        <span class="session-row__title">${title}</span>
        ${session.pinned ? html`<span class="session-pin" aria-label="Pinned" title="Pinned"><${Icon} name="pin" size=${12} /></span>` : null}
        ${delegateBadge}
        <span class=${`session-row__meta status--${status.kind}${status.label === age ? " session-row__age" : ""}`} title=${status.title || ageTitle}>${status.label}</span>
      </button>
      ${quickSettle ? html`<${SettleAction} session=${session} connected=${connected} />` : null}
      ${popup}
      </div>
    `;
  }
  return html`
    <div class=${`session-card-wrap ${quickSettle ? "has-quick-action" : ""}`} role="listitem">
      <button
        ...${details.trigger}
        class=${`session-row session-card ${selected ? "is-selected" : ""} ${working ? "is-working" : ""} ${outsideScope ? "is-outside-scope" : ""}`}
        aria-current=${selected ? "page" : undefined}
        onClick=${select}
        onContextMenu=${openMenu}
        onKeyDown=${menuKeys}
      >
        <span class="session-card__top">
          <span class="session-card__project" title=${directory}>${projectName}</span>
          ${(pinned || session.pinned) ? html`<span class="session-pin" aria-label="Pinned" title="Pinned"><${Icon} name="pin" size=${12} /></span>` : null}
          ${isSettled ? html`<span class="session-settled-label" title=${ageTitle}>Settled</span>` : null}
          ${delegateBadge}
          <span class="session-card__status-slot" title=${status.title || ageTitle}><${SessionStatus} runtime=${active} attention=${attention} done=${done} queue=${session.queue} age=${age} delegation=${delegation} /></span>
        </span>
        <span class="session-row__title">${title}</span>
      </button>
      ${quickSettle ? html`<${SettleAction} session=${session} connected=${connected} />` : null}
      ${popup}
    </div>
  `;
}

function useSessionDetails(sessionID) {
  const id = `session-details-${sessionID}`;
  const panel = useRef(null);
  const timer = useRef(null);
  const intent = useRef(null);
  const close = () => {
    clearTimeout(timer.current);
    panel.current?.hidePopover?.();
  };
  const show = (row) => {
    clearTimeout(timer.current);
    const popup = panel.current;
    if (!popup?.showPopover || !row.isConnected) return;
    popup.showPopover();
    const { left, right, top, bottom } = row.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = popup;
    const fitsBeside = right + width + 16 <= window.innerWidth;
    const x = fitsBeside ? right + 8 : Math.min(left, window.innerWidth - width - 8);
    const y = fitsBeside ? top : bottom + height + 16 <= window.innerHeight ? bottom + 8 : top - height - 8;
    popup.style.left = `${Math.max(8, x)}px`;
    popup.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
  };
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, 130);
  };
  useEffect(() => () => { clearTimeout(timer.current); clearTimeout(intent.current); }, []);
  return {
    close,
    trigger: {
      "aria-describedby": id,
      onPointerEnter: (event) => {
        if (event.pointerType === "touch") return;
        const row = event.currentTarget;
        clearTimeout(timer.current);
        clearTimeout(intent.current);
        // Skips the rows that the pointer only passes.
        intent.current = setTimeout(() => controller.prefetchSession(sessionID), 40);
        timer.current = setTimeout(() => { if (row.matches(":hover")) show(row); }, 350);
      },
      onPointerLeave: () => { clearTimeout(intent.current); leave(); },
      onPointerDown: () => controller.prefetchSession(sessionID),
      onFocus: (event) => { if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget); },
      onBlur: close,
    },
    popup: { id, ref: panel, onPointerEnter: () => clearTimeout(timer.current), onPointerLeave: leave },
  };
}

function SettleAction({ session, connected }) {
  const settled = Boolean(session.archivedAt);
  const label = settled ? "Unsettle" : "Settle";
  return html`<button
    class=${`session-quick-action ${settled ? "is-unsettle" : ""}`}
    type="button"
    title=${`${label} session`}
    aria-label=${`${label} ${session.title || "session"}`}
    disabled=${!connected}
    onClick=${(event) => {
      event.stopPropagation();
      controller.patchSession(session.id, { archived: !settled }).catch((error) => controller.notice(error?.message || String(error)));
    }}
  >
    <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13"><path d=${settled ? "M6 3 2.5 6.5 6 10M3 6.5h6a4 4 0 0 1 0 8" : "m3 8.2 3 3L13 4.7"} fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>
    ${settled ? null : html`<span>Settle</span>`}
  </button>`;
}

function SessionStatus({ runtime, attention, done, queue, age, delegation }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (runtime?.state !== "running") return;
    const id = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(id);
  }, [runtime?.state, runtime?.startedAt]);
  const status = sessionStatusDescriptor({ runtime, attention, done, queue, age, delegation });
  if (status.kind === "working") {
    return html`<span class="status status--working"><span class="working-glyph" aria-hidden="true"></span><span role="status">Working</span><span class="working-duration" aria-hidden="true">${workingDuration(runtime.startedAt).replace("Working ", "")}</span></span>`;
  }
  return html`<span class=${`status status--${status.kind}${status.label === age ? " session-row__age" : ""}`}>${status.label}</span>`;
}

function DraftRow({ draft, location, selected }) {
  const preview = (draft.text || "Untitled draft").trim().replace(/\s+/g, " ").slice(0, 72);
  const projectName = location?.name || compactPath(draft.location);
  return html`<button class=${`session-row session-card draft-row ${selected ? "is-selected" : ""}`} aria-current=${selected ? "page" : undefined} onClick=${() => navigate(draftPath(draft.id))}>
    <span class="session-card__top">
      <span class="session-card__project">${projectName}</span>
      <span class="status status--draft">Draft</span>
    </span>
    <span class="session-row__title">${preview}</span>
    <span class="draft-row__details">
      <span class="draft-row__summary">${draft.attachments?.length ? `${draft.attachments.length} attachment${draft.attachments.length === 1 ? "" : "s"}` : compactPath(draft.location)}</span>
      <span class="session-row__meta">${shortAge(draft.updatedAt)}</span>
    </span>
  </button>`;
}

function SidebarResizeHandle() {
  const onPointerDown = (event) => {
    if (window.innerWidth <= 900) return;
    const startX = event.clientX;
    const current = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width")) || 286;
    const move = (moveEvent) => {
      const width = Math.max(250, Math.min(430, current + moveEvent.clientX - startX));
      document.documentElement.style.setProperty("--sidebar-width", `${width}px`);
      localStorage.setItem("yoke.web.sidebarWidth", String(width));
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  };
  return html`<div class="sidebar-resize" role="separator" aria-orientation="vertical" onPointerDown=${onPointerDown}></div>`;
}

function projectOptions(sessions, drafts, locations) {
  const directories = new Set([
    ...sessions.map((session) => session.location?.directory).filter(Boolean),
    ...drafts.map((draft) => draft.location).filter(Boolean),
  ]);
  return [...directories]
    .map((directory) => ({ directory, name: locations[directory]?.name || compactPath(directory) }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.directory.localeCompare(right.directory));
}

function compactPath(path) {
  if (!path) return "Unknown project";
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || path;
}
