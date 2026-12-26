// @ts-check

export function installKeybindings(actions) {
  let lastEscapeAt = 0;
  let lastEscapeTarget = null;
  const handler = (event) => {
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (event.key !== "Escape") lastEscapeAt = 0;
    if (command && event.shiftKey && !event.altKey && key === "o") return invoke(event, actions.newSession);
    if (command && key === "k") return invoke(event, actions.palette);
    if (command && !event.shiftKey && !event.altKey && key === "b") {
      return invoke(event, actions.toggleSidebar);
    }
    if (event.key === "Escape") {
      const now = performance.now();
      if (lastEscapeAt > 0 && now - lastEscapeAt <= 650 && actions.interrupt?.(lastEscapeTarget)) {
        lastEscapeAt = 0;
        lastEscapeTarget = null;
        event.preventDefault();
        return;
      }
      const handled = actions.escape?.(event);
      lastEscapeAt = handled ? 0 : now;
      lastEscapeTarget = handled ? null : actions.interruptTarget?.() ?? null;
      if (handled) event.preventDefault();
      return;
    }
    if (event.altKey && !command && !event.shiftKey && !event.isComposing && !event.defaultPrevented
      && !document.querySelector('[role="dialog"][aria-modal="true"], .modal-backdrop')) {
      if (event.key === "ArrowDown") return invoke(event, () => actions.switchSession?.(1));
      if (event.key === "ArrowUp") return invoke(event, () => actions.switchSession?.(-1));
    }
  };
  document.addEventListener("keydown", handler);
  return () => document.removeEventListener("keydown", handler);
}

function invoke(event, action) {
  if (!action) return;
  event.preventDefault();
  action();
}
