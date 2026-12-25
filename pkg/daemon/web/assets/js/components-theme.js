import { html, useState } from "../vendor/htm-preact.js";

const key = "byoke.theme";

function apply(mode) {
  document.documentElement.dataset.theme = mode;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", mode === "light" ? "#fafafa" : "#101216");
}

if (typeof document !== "undefined") {
  let saved;
  try {
    saved = localStorage.getItem(key);
  } catch {
    /* Storage may be disabled. */
  }
  apply(saved === "light" ? "light" : "dark");
}

export function ThemeToggle() {
  const [mode, setMode] = useState(document.documentElement.dataset.theme);
  function toggle() {
    const next = mode === "light" ? "dark" : "light";
    apply(next);
    setMode(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      /* Theme still applies to this tab. */
    }
  }
  return html`<button
    class="icon-button"
    title="Switch appearance"
    aria-label="Switch appearance"
    onClick=${toggle}
  >
    ${mode === "light" ? "☾" : "☼"}
  </button>`;
}
