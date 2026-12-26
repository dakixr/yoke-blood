import { compactPath } from "../lib/path.js";
import { html, useEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { errorMessage } from "../lib/errors.js";
import { currentRoute } from "../router/router.js";
import { childTaskIndex, isDelegatedSession } from "../session/delegation-logic.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { sidebarSessionGroups } from "../state/session-order.js";
import { ConnectionDot } from "./connection-dot.js";
import { Icon } from "./icons.js";
import { SessionContextMenu } from "./session-context-menu.js";
import { DraftRow, SessionRow } from "./session-row.js";

const FIRST_ROWS = 30;
const ROWS_ADDED = 60;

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
  const [drawnRows, setDrawnRows] = useState(FIRST_ROWS);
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
          <button class="brand" type="button" title="New session" onClick=${() => controller.drafts.create()}>byoke</button>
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
          <button class="new-session-button" aria-label="New session" title="New session" onClick=${() => controller.drafts.create()}><${Icon} name="compose" size=${18} /></button>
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
            ${inbox.slice(0, drawnRows).map((session) => row(session, { outsideScope: Boolean(projectScope && !matchesScope(session)) }))}
            ${inbox.length > drawnRows ? html`<${MoreRows} key=${drawnRows} scrollRef=${scrollRef} onNear=${() => setDrawnRows((count) => count + ROWS_ADDED)} />`
              : sessionCursor ? html`<${OlderSessions} cursor=${sessionCursor} scrollRef=${scrollRef} enabled=${connected && (open || peeking)} />` : null}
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

/** Draws more of the rows that are loaded once the end of the drawn ones comes near. */
function MoreRows({ scrollRef, onNear }) {
  const sentinel = useRef(null);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) onNear(); },
      { root: scrollRef.current, rootMargin: "0px 0px 600px 0px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, []);
  return html`<div ref=${sentinel} class="sidebar-page-loader"></div>`;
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
        .catch((failure) => { if (owned) setError(errorMessage(failure)); })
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
