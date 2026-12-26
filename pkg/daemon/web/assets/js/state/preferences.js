import { appearanceMode, COLOR_THEMES } from "../lib/themes.js";

export const PREFERENCES_KEY = "yoke.web.preferences.v1";
export const DEFAULT_PREFERENCES = Object.freeze({
  theme: "dark",
  colorTheme: "byoke",
});

export function normalizePreferences(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    theme: ["dark", "light", "system"].includes(source.theme) ? source.theme : DEFAULT_PREFERENCES.theme,
    colorTheme: COLOR_THEMES.some((theme) => theme.value === source.colorTheme) ? source.colorTheme : DEFAULT_PREFERENCES.colorTheme,
  };
}

export function readPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY));
    // Before 0.10 each choice had its own key.
    return normalizePreferences(saved ?? { theme: localStorage.getItem("byoke.theme"), colorTheme: localStorage.getItem("byoke.colorTheme") });
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function writePreferences(preferences) {
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(normalizePreferences(preferences)));
    return true;
  } catch {
    return false;
  }
}

export function installPreferenceEffects(store) {
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
  let applied = null;
  const apply = () => {
    const preferences = store.getState().preferences;
    const root = document.documentElement;
    root.dataset.theme = appearanceMode(preferences, systemTheme.matches);
    root.dataset.colorTheme = preferences.colorTheme;
    document.title = "byoke";
    const icon = document.querySelector('link[rel="icon"]');
    icon?.setAttribute("href", "/assets/favicon.svg");
    icon?.setAttribute("type", "image/svg+xml");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg").trim());
    applied = preferences;
  };
  apply();
  const unsubscribe = store.subscribe(() => {
    if (store.getState().preferences !== applied) apply();
  });
  const onSystemTheme = () => {
    if (store.getState().preferences.theme === "system") apply();
  };
  const onStorage = (event) => {
    if (event.key !== PREFERENCES_KEY && event.key !== null) return;
    store.setState((state) => ({ ...state, preferences: readPreferences() }));
  };
  systemTheme.addEventListener("change", onSystemTheme);
  window.addEventListener("storage", onStorage);
  return () => {
    unsubscribe();
    systemTheme.removeEventListener("change", onSystemTheme);
    window.removeEventListener("storage", onStorage);
  };
}
