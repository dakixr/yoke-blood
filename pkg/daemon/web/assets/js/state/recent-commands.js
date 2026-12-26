const KEY = "byoke:recent-commands";

export function recentCommands() {
  try {
    const names = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [];
  } catch { return []; }
}

export function rememberCommand(name) {
  try { localStorage.setItem(KEY, JSON.stringify([name, ...recentCommands().filter((item) => item !== name)].slice(0, 5))); }
  catch { /* Only the order of a menu. */ }
}
