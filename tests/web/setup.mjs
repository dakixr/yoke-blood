import { registerHooks } from "node:module";

// Node has no browser storage. Tests that need more of a browser set it up themselves.
class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}
for (const name of ["localStorage", "sessionStorage"]) {
  Object.defineProperty(globalThis, name, { value: new MemoryStorage(), writable: true, configurable: true });
}

// The page maps these names in index.html.
const vendor = new URL("../../pkg/daemon/web/assets/vendor/", import.meta.url);
registerHooks({ resolve: (name, context, next) => next(({ preact: `${vendor}preact.module.js`, "preact/hooks": `${vendor}hooks.module.js` })[name] || name, context) });
