import { html, useEffect, useRef } from "../../vendor/htm-preact.js";

const OPEN_DELAY_MS = 350;
const CLOSE_DELAY_MS = 130;

/** Folder, model and branch, shown beside a compact session row on hover or keyboard focus. */
export function useSessionDetails(sessionID) {
  const id = `session-details-${sessionID}`;
  const panel = useRef(null);
  const timer = useRef(null);
  const close = () => {
    clearTimeout(timer.current);
    if (panel.current?.matches?.(":popover-open")) panel.current.hidePopover();
  };
  const show = (row) => {
    clearTimeout(timer.current);
    const popup = panel.current;
    if (!popup?.showPopover || !row.isConnected) return;
    if (!popup.matches(":popover-open")) popup.showPopover();
    const { left, right, top, bottom } = row.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = popup;
    const beside = right + width + 16 <= window.innerWidth;
    const x = beside
      ? right + 8
      : Math.min(left, window.innerWidth - width - 8);
    const below = bottom + height + 16 <= window.innerHeight;
    const y = beside ? top : below ? bottom + 8 : top - height - 8;
    popup.style.left = `${Math.max(8, x)}px`;
    popup.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
  };
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, CLOSE_DELAY_MS);
  };
  useEffect(() => {
    // The popup is fixed to the window, so it must not outlive the row's position.
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, []);
  return {
    trigger: {
      "aria-describedby": id,
      onPointerEnter: (event) => {
        if (event.pointerType === "touch") return;
        const row = event.currentTarget;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          if (row.matches(":hover")) show(row);
        }, OPEN_DELAY_MS);
      },
      onPointerLeave: leave,
      onPointerDown: close,
      onFocus: (event) => {
        if (event.currentTarget.matches(":focus-visible"))
          show(event.currentTarget);
      },
      onBlur: close,
    },
    popup: {
      id,
      ref: panel,
      onPointerEnter: () => clearTimeout(timer.current),
      onPointerLeave: leave,
    },
  };
}

export function SessionDetails({ details, session, location, outsideScope }) {
  const directory = session.location?.directory;
  return html`<div
    ...${details.popup}
    class="session-details"
    role="tooltip"
    popover="auto"
  >
    <dl>
      <dt>Folder</dt>
      <dd>${directory || "Unknown"}</dd>
      <dt>Model</dt>
      <dd>${session.selection?.model || "Not set"}</dd>
      <dt>Branch</dt>
      <dd>${location?.git?.branch || "Unavailable"}</dd>
    </dl>
    ${
      outsideScope
        ? html`<span class="session-details__scope"
            >Outside the project filter</span
          >`
        : null
    }
  </div>`;
}
