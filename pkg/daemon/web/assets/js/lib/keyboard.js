// @ts-check

/** One Escape closes what is open, or stops the turn. Two while idle go back to an earlier prompt. */
export function installKeybindings(actions) {
  let lastEscapeAt = 0;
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
      // A menu or picker that closed on this key already used it.
      if (event.defaultPrevented || event.isComposing || event.repeat) { lastEscapeAt = 0; return; }
      const now = performance.now();
      const twice = lastEscapeAt > 0 && now - lastEscapeAt <= 650;
      const handled = actions.escape?.(event) || actions.interrupt?.() || (twice && actions.rewind?.());
      lastEscapeAt = handled ? 0 : now;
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
