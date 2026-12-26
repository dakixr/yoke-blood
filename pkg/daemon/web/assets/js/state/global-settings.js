import { api } from "../api/client.js";
import { store } from "./store.js";

function update(patch) {
  store.setState((state) => ({ ...state, globalSettings: { ...state.globalSettings, ...patch } }));
}

function errorMessage(error, fallback) {
  const details = error.details?.errors;
  if (!Array.isArray(details) || !details.length) return error.message || fallback;
  return details.map((item) => `${(item.loc || []).filter((part) => !["body", "config"].includes(part)).join(".") || "Configuration"}: ${item.msg}`).join(" ");
}

function normalized(config) {
  return {
    default_model: config?.default_model || null,
    default_reasoning_effort: config?.default_reasoning_effort || null,
    capabilities: Object.fromEntries(Object.entries(config?.capabilities || {}).sort()),
    tools: Object.fromEntries(Object.entries(config?.tools || {}).sort()),
  };
}

export function settingsDirty(settings = store.getState().globalSettings) {
  return !!settings.snapshot && JSON.stringify(normalized(settings.draft)) !== JSON.stringify(normalized(settings.snapshot.config));
}

export async function loadGlobalSettings() {
  const current = store.getState().globalSettings;
  if (current.loading || current.saving || settingsDirty(current)) return;
  update({ loading: true, error: null, conflict: false, saved: false });
  try {
    const snapshot = await api.globalSettings();
    update({ snapshot, draft: normalized(snapshot.config) });
  } catch (error) {
    update({ snapshot: null, draft: null, error: errorMessage(error, "Could not load global settings.") });
  } finally {
    update({ loading: false });
  }
}

export function editGlobalSettings(patch) {
  const current = store.getState().globalSettings;
  if (!current.draft || current.loading || current.saving) return;
  update({ draft: { ...current.draft, ...patch }, saved: false, error: current.conflict ? current.error : null });
}

export function setPolicy(section, name, policy) {
  const entries = { ...store.getState().globalSettings.draft[section] };
  if (policy === "default") delete entries[name];
  editGlobalSettings({ [section]: policy === "default" ? entries : { ...entries, [name]: policy } });
}

export async function discardGlobalSettings() {
  if (store.getState().globalSettings.saving) return;
  const snapshot = store.getState().globalSettings.snapshot;
  update({ draft: normalized(snapshot?.config), error: null, conflict: false, saved: false });
  await loadGlobalSettings();
}

export async function saveGlobalSettings() {
  const current = store.getState().globalSettings;
  if (!settingsDirty(current) || current.saving || current.loading || current.conflict) return;
  update({ saving: true, error: null, saved: false });
  try {
    const snapshot = await api.saveGlobalSettings(current.snapshot.revision, current.draft);
    update({ snapshot, draft: normalized(snapshot.config), saved: true });
    // New drafts must fetch fresh effective defaults, including workspace overrides.
    // Existing drafts and running sessions keep their explicit selections.
    store.setState((state) => ({ ...state, providerCatalogs: {} }));
  } catch (error) {
    update({ error: errorMessage(error, "Could not save global settings."), conflict: error.status === 409 });
  } finally {
    update({ saving: false });
  }
}
