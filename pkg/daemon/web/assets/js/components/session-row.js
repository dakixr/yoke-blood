import { compactPath } from "../lib/path.js";
import { html, useEffect, useLayoutEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { formatDateTime, shortAge, workingDuration } from "../lib/duration.js";
import { draftPath, navigate } from "../router/router.js";
import { activeDelegates } from "../session/delegation-logic.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { Icon } from "./icons.js";
import { canSettleSession } from "./session-eligibility.js";
import { sessionStatusDescriptor } from "./sidebar-status.js";

// One session or draft in the sidebar.
export function SessionRow({ session, active, attention, selected, done, location, pinned = false, settled = false, outsideScope = false, settleSupported = false, connected = true, onOpenMenu }) {
  const delegation = useStore((state) => state.delegation[session.id]);
  const waiting = activeDelegates(delegation).length > 0;
  // Only the names of waiting delegates need the other sessions.
  const sessions = useStore((state) => waiting ? state.sessions : null);
  const directory = session.location?.directory || "";
  const projectName = location?.name || compactPath(directory);
  const title = session.title || "New session";
  const details = useSessionDetails(session.id);
  const isSettled = Boolean(session.archivedAt);
  const ageTime = isSettled ? session.archivedAt : session.time?.lastUserMessage || session.time?.created || session.time?.updated;
  const popup = details.shown ? html`<div ...${details.popup} class="session-details" role="tooltip" popover="auto">
    <dl>
      <dt>Folder</dt><dd>${directory || "Unknown"}</dd>
      <dt>Model</dt><dd>${session.selection?.model || "Not set"}</dd>
      <dt>Branch</dt><dd>${location?.git?.branch || "Unavailable"}</dd>
      ${ageTime ? html`<dt>${isSettled ? "Settled" : session.time?.lastUserMessage ? "Last message" : "Created"}</dt><dd>${formatDateTime(ageTime)}</dd>` : null}
    </dl>
    ${outsideScope ? html`<span class="session-details__scope">Outside the project filter</span>` : null}
  </div>` : null;
  const age = shortAge(ageTime);
  const attentionCount = (attention?.permissions || 0) + (attention?.questions || 0);
  const working = active?.state === "running" && attentionCount === 0;
  const status = sessionStatusDescriptor({ runtime: active, attention, done, queue: session.queue, age, delegation, sessions });
  const delegateCount = activeDelegates(delegation).length;
  const delegateBadge = delegateCount ? html`<span class="session-delegate-count" title=${`${delegateCount} active ${delegateCount === 1 ? "delegate" : "delegates"}`} aria-label=${`${delegateCount} active ${delegateCount === 1 ? "delegate" : "delegates"}`}><${Icon} name="robot" size=${13} />${delegateCount}</span>` : null;
  const quickSettle = Boolean(settleSupported && canSettleSession(session, active, delegation));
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
        <span class=${`session-row__meta status--${status.kind}${status.label === age ? " session-row__age" : ""}`} title=${status.title || undefined}>${status.label}</span>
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
          ${isSettled ? html`<span class="session-settled-label">Settled</span>` : null}
          ${delegateBadge}
          <span class="session-card__status-slot" title=${status.title || undefined}><${SessionStatus} runtime=${active} attention=${attention} done=${done} queue=${session.queue} age=${age} delegation=${delegation} /></span>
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
  // The row to show the panel beside. The panel exists only while there is one.
  const [row, setRow] = useState(null);
  const close = () => {
    clearTimeout(timer.current);
    setRow(null);
  };
  const show = (next) => {
    clearTimeout(timer.current);
    if (next.isConnected) setRow(next);
  };
  useLayoutEffect(() => {
    const popup = panel.current;
    if (!row || !popup?.showPopover) return;
    popup.showPopover();
    const { left, right, top, bottom } = row.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = popup;
    const fitsBeside = right + width + 16 <= window.innerWidth;
    const x = fitsBeside ? right + 8 : Math.min(left, window.innerWidth - width - 8);
    const y = fitsBeside ? top : bottom + height + 16 <= window.innerHeight ? bottom + 8 : top - height - 8;
    popup.style.left = `${Math.max(8, x)}px`;
    popup.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
  }, [row]);
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, 130);
  };
  useEffect(() => () => { clearTimeout(timer.current); clearTimeout(intent.current); }, []);
  return {
    close,
    shown: Boolean(row),
    trigger: {
      "aria-describedby": row ? id : undefined,
      onPointerEnter: (event) => {
        if (event.pointerType === "touch") return;
        const target = event.currentTarget;
        clearTimeout(timer.current);
        clearTimeout(intent.current);
        // Skips the rows that the pointer only passes.
        intent.current = setTimeout(() => controller.conversation.prefetchSession(sessionID), 40);
        timer.current = setTimeout(() => { if (target.matches(":hover")) show(target); }, 350);
      },
      onPointerLeave: () => { clearTimeout(intent.current); leave(); },
      onPointerDown: () => controller.conversation.prefetchSession(sessionID),
      onFocus: (event) => { if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget); },
      onBlur: close,
    },
    // Scrolling, Escape and other panels close it too.
    popup: { id, ref: panel, onToggle: (event) => { if (event.newState === "closed") setRow(null); }, onPointerEnter: () => clearTimeout(timer.current), onPointerLeave: leave },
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
      controller.patchSession(session.id, { archived: !settled }).catch(controller.report);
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

export function DraftRow({ draft, location, selected }) {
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
