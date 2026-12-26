// @ts-check

import { api } from "../api/client.js";
import { randomUUID } from "../lib/id.js";
import { draftPath, navigate } from "../router/router.js";
import { defaultProvider } from "../session/model-picker-logic.js";
import { clearImageUploads } from "./image-uploads.js";
import { readDrafts, writeDrafts } from "./local-state.js";
import { provisionalSessionTitle } from "./message-snapshot.js";
import { installSessionSummary } from "./optimistic-projections.js";
import { store } from "./store.js";

/** Sessions that have not been sent yet. */
export class Drafts {
  constructor(app) {
    this.app = app;
    this.defaultLoads = new Map();
    this.defaultCancels = new Map();
  }

  create({ navigate: shouldNavigate = true, location = null, selection = null } = {}) {
    this.app.clearNotice();
    const id = `draft_${randomUUID()}`;
    const state = store.getState();
    const recent = location || state.recentLocations[0]?.directory || "";
    const preferred = defaultProvider(state.providerCatalogs?.[recent] || state.providers);
    const draft = {
      id,
      text: "",
      location: recent,
      provider: selection?.provider || preferred?.id || "",
      model: selection?.model || preferred?.currentModel || "",
      reasoningEffort: selection?.reasoningEffort || preferred?.currentReasoningEffort || "",
      attachments: [],
      updatedAt: new Date().toISOString(),
    };
    store.setState((state) => ({ ...state, drafts: { ...state.drafts, [id]: draft } }));
    const lifecycleEpoch = this.app.lifecycleEpoch;
    const pendingExtras = this.app.bootstrapExtras?.epoch === lifecycleEpoch
      ? this.app.bootstrapExtras.pending : null;
    if ((!selection && recent) || (!recent && pendingExtras)) {
      const canceled = new Promise((resolve) => this.defaultCancels.set(id, resolve));
      const automatic = (async () => {
        if (!recent) await pendingExtras;
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
        let current = store.getState().drafts[id];
        // A New click can precede the deferred recent-workspace response.
        // Fill only untouched binding fields; keep the user's text and choices.
        if (!current || current.location !== draft.location) return;
        const directory = recent || store.getState().recentLocations[0]?.directory || "";
        if (!directory) return;
        if (selection) {
          if (!recent) this.update(id, { location: directory });
          return;
        }
        const providers = await this.app.selection.loadProviders(directory).catch(() => []);
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
        current = store.getState().drafts[id];
        const refreshed = defaultProvider(providers);
        if (!current || current.location !== draft.location) return;
        // Publish the workspace and its defaults together so mounted picker
        // effects cannot mistake an automatic fallback for an explicit edit.
        const patch = { location: directory };
        // A late catalog response must not replace a choice made in the draft.
        if (refreshed && current.provider === draft.provider && current.model === draft.model
          && current.reasoningEffort === draft.reasoningEffort) {
          Object.assign(patch, {
            provider: refreshed.id,
            model: refreshed.currentModel,
            reasoningEffort: refreshed.currentReasoningEffort || "",
          });
        }
        this.update(id, patch);
      })().catch(() => {});
      const defaults = Promise.race([automatic, canceled]).finally(() => {
        this.defaultLoads.delete(id);
        this.defaultCancels.delete(id);
      });
      this.defaultLoads.set(id, defaults);
    }
    if (shouldNavigate) navigate(draftPath(id));
    return id;
  }

  update(id, patch) {
    const current = store.getState().drafts[id] || { id, attachments: [] };
    // An explicit workspace must not wait for optional startup scans.
    if (patch.location !== undefined && patch.location !== current.location) this.defaultCancels.get(id)?.();
    const draft = { ...current, ...patch, id, updatedAt: new Date().toISOString() };
    const drafts = { ...store.getState().drafts, [id]: draft };
    store.setState((state) => ({ ...state, drafts }));
    const persistedDrafts = { ...readDrafts() };
    if ((draft.text || "").trim() || draft.attachments?.length) persistedDrafts[id] = draft;
    else delete persistedDrafts[id];
    writeDrafts(persistedDrafts);
  }

  delete(id) {
    this.defaultCancels.get(id)?.();
    clearImageUploads(`draft:${id}`);
    const drafts = { ...store.getState().drafts };
    delete drafts[id];
    const persistedDrafts = { ...readDrafts() };
    delete persistedDrafts[id];
    writeDrafts(persistedDrafts);
    store.setState((state) => ({ ...state, drafts }));
  }

  async submit(id, { delivery = "steer", background = false } = {}) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    await this.defaultLoads.get(id);
    if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
    const draft = store.getState().drafts[id];
    if (!draft) throw new Error("Draft was not found.");
    if (!(draft.text || "").trim() && !draft.attachments?.length) throw new Error("Write a prompt or attach an image first.");
    const sessionID = await this.createSession(id);
    if (!this.app.ownsLifecycle(lifecycleEpoch) || !sessionID) return;
    if (!background) this.app.selectSession(sessionID);
    try {
      await this.app.submissions.submit(sessionID, {
        text: draft.text || "",
        attachments: draft.attachments || [],
        delivery,
      });
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
      this.delete(id);
      if (background) {
        this.create({
          location: draft.location || null,
          selection: {
            provider: draft.provider || "",
            model: draft.model || "",
            reasoningEffort: draft.reasoningEffort || "",
          },
        });
      }
    } catch (error) {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
      if (!background && draft.text) this.app.setSessionField(sessionID, "editorHandoff", draft.text);
      throw error;
    }
  }

  async createSession(id, { titleText = null } = {}) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    await this.defaultLoads.get(id);
    if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
    const draft = store.getState().drafts[id];
    if (!draft) throw new Error("Draft was not found.");
    const location = draft.location || store.getState().recentLocations[0]?.directory;
    if (!location) throw new Error("Choose a working location first.");
    const sessionID = `web_${randomUUID()}`;
    const selection = draft.provider && draft.model ? {
      provider: draft.provider,
      model: draft.model,
      reasoningEffort: draft.reasoningEffort || null,
    } : undefined;
    const response = await api.createSession({
      id: sessionID,
      location: { directory: location },
      title: titleText === null ? null : provisionalSessionTitle(titleText),
      selection,
    });
    if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
    store.setState((state) => {
      const next = installSessionSummary(state, response.data, { moveToFront: true });
      const revision = response.data.queue?.revision || 0;
      return {
        ...next,
        attention: {
          ...next.attention,
          [sessionID]: { permissions: 0, questions: 0 },
        },
        sessionData: {
          ...next.sessionData,
          [sessionID]: {
            ...next.sessionData[sessionID],
            loaded: true,
            loading: false,
            messageSnapshotLoaded: false,
            messages: next.sessionData[sessionID]?.messages || [],
            queue: next.sessionData[sessionID]?.queue || { revision, items: [] },
            permissions: next.sessionData[sessionID]?.permissions || [],
            questions: next.sessionData[sessionID]?.questions || [],
          },
        },
      };
    });
    this.app.queue.serverRevisions.set(sessionID, response.data.queue?.revision || 0);
    // A project becomes "recent" the moment it holds a session, so the location
    // picker must learn about it without waiting for a page reload.
    void this.app.workspace.refreshLocations(location).catch(() => {});
    return sessionID;
  }

  async finish(id, sessionID) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.delete(id);
    this.app.selectSession(sessionID);
    await this.app.conversation.load(sessionID, { force: true });
    if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
  }

  async runShell(draftID, command) {
    const sessionID = await this.createSession(draftID, { titleText: null });
    if (!sessionID) return;
    try { await this.app.runShell(sessionID, command); }
    finally { await this.finish(draftID, sessionID); }
  }
}
