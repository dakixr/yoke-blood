import { html, useEffect, useRef, useState } from "../vendor/htm-preact.js";

const modeKey = "byoke.theme";
const colorKey = "byoke.colorTheme";

export const COLOR_THEMES = [
  ["byoke", "byoke"],
  ["github", "GitHub"],
  ["nord", "Nord"],
  ["dracula", "Dracula"],
  ["tokyo-night", "Tokyo Night"],
  ["catppuccin", "Catppuccin"],
];

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; /* Storage may be disabled. */
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* The choice still applies to this tab. */
  }
}

function apply({ mode, color }) {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.dataset.colorTheme = color;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute(
      "content",
      getComputedStyle(root).getPropertyValue("--bg").trim(),
    );
}

function current() {
  const color = read(colorKey);
  return {
    mode: read(modeKey) === "light" ? "light" : "dark",
    color: COLOR_THEMES.some(([value]) => value === color) ? color : "byoke",
  };
}

if (typeof document !== "undefined") apply(current());

export function ThemeToggle() {
  const [theme, setTheme] = useState(current);
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event) => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      event.stopPropagation();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  function choose(change) {
    const next = { ...theme, ...change };
    apply(next);
    setTheme(next);
    save(modeKey, next.mode);
    save(colorKey, next.color);
  }
  return html`<span class="theme-picker" ref=${root}>
    <button
      class="icon-button"
      title="Appearance"
      aria-label="Appearance"
      aria-expanded=${open}
      onClick=${() => setOpen(!open)}
    >
      ${theme.mode === "light" ? "☾" : "☼"}
    </button>
    ${
      open
        ? html`<div class="theme-menu" role="group" aria-label="Appearance">
            <div class="theme-menu__modes">
              ${["dark", "light"].map(
                (mode) =>
                  html`<button
                    aria-pressed=${theme.mode === mode}
                    onClick=${() => choose({ mode })}
                  >
                    ${mode === "dark" ? "Dark" : "Light"}
                  </button>`,
              )}
            </div>
            ${COLOR_THEMES.map(
              ([value, label]) =>
                html`<button
                  aria-pressed=${theme.color === value}
                  onClick=${() => choose({ color: value })}
                >
                  ${label}
                </button>`,
            )}
          </div>`
        : null
    }
  </span>`;
}
