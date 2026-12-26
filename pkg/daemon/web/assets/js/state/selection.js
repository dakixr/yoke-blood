// @ts-check

import { api } from "../api/client.js";
import { currentRoute } from "../router/router.js";
import { store } from "./store.js";

const SUMMARY_REFRESH_MS = 250;

/** The model and effort of a session or draft. */
export class ModelSelection {
  constructor(app) {
    this.app = app;
    this.generation = new Map();
    this.chains = new Map();
    this.pending = new Map();
  }

  /** The connection starts over, so answers still on their way no longer count. */
  retire() {
    this.generation.clear();
    this.chains.clear();
    this.pending.clear();
  }

  async set(sessionID, provider, model, reasoningEffort) {
    this.app.workspace.require(sessionID);
    const previous = store.getState().sessions[sessionID]?.selection || null;
    const previousContextUsage = store.getState().sessionData[sessionID]?.contextUsage || null;
    const generation = (this.generation.get(sessionID) || 0) + 1;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.generation.set(sessionID, generation);
    const desired = {
      provider,
      model,
      reasoningEffort: reasoningEffort || null,
    };
    this.pending.set(sessionID, desired);
    store.setState((state) => {
      const session = state.sessions[sessionID];
      if (!session) return state;
      return {
        ...state,
        sessions: {
          ...state.sessions,
          [sessionID]: {
            ...session,
            selection: desired,
            contextUsage: null,
            coldCompaction: null,
          },
        },
        sessionData: {
          ...state.sessionData,
          [sessionID]: {
            ...state.sessionData[sessionID],
            contextUsage: null,
          },
        },
      };
    });

    const prior = this.chains.get(sessionID) || Promise.resolve();
    const task = prior.catch(() => {}).then(async () => {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      try {
        const response = await api.selectModel(sessionID, desired);
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.generation.get(sessionID) === generation) {
          this.pending.delete(sessionID);
          const effective = response.data?.effective;
          if (effective) {
            store.setState((state) => {
              const session = state.sessions[sessionID];
              if (!session) return state;
              return {
                ...state,
                sessions: {
                  ...state.sessions,
                  [sessionID]: { ...session, selection: effective, contextUsage: null },
                },
              };
            });
          }
          this.app.schedule(`summary:${sessionID}`, SUMMARY_REFRESH_MS, () => this.app.refreshSessionSummary(sessionID));
        }
        return response.data;
      } catch (error) {
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.generation.get(sessionID) === generation) {
          this.pending.delete(sessionID);
          if (previous) {
            store.setState((state) => {
              const session = state.sessions[sessionID];
              if (!session) return state;
              return {
                ...state,
                sessions: {
                  ...state.sessions,
                  [sessionID]: { ...session, selection: previous, contextUsage: previousContextUsage },
                },
                sessionData: {
                  ...state.sessionData,
                  [sessionID]: {
                    ...state.sessionData[sessionID],
                    contextUsage: previousContextUsage,
                  },
                },
              };
            });
          }
          this.app.schedule(`summary:${sessionID}`, SUMMARY_REFRESH_MS, () => this.app.refreshSessionSummary(sessionID));
        }
        throw error;
      }
    });
    const chained = task.finally(() => {
      if (this.chains.get(sessionID) === chained) {
        this.chains.delete(sessionID);
      }
    });
    this.chains.set(sessionID, chained);
    return chained;
  }

  async cycleEffort() {
    const state = store.getState();
    const route = currentRoute();
    let directory = "";
    let provider = "";
    let model = "";
    let currentEffort = "";
    let sessionID = null;
    let draftID = null;
    if (route.name === "session") {
      sessionID = route.sessionID;
      const session = state.sessions[sessionID];
      if (!session) return false;
      const runtime = state.active[sessionID];
      if (runtime?.state && runtime.state !== "idle" && runtime.state !== "error") {
        this.app.notice("Thinking effort can be changed when the current turn settles.");
        return false;
      }
      directory = session.location?.directory || "";
      provider = session.selection?.provider || "";
      model = session.selection?.model || "";
      currentEffort = session.selection?.reasoningEffort || "";
    } else if (route.name === "new") {
      draftID = route.draftID;
      const draft = state.drafts[draftID];
      if (!draft) return false;
      directory = draft.location || "";
      provider = draft.provider || "";
      model = draft.model || "";
      currentEffort = draft.reasoningEffort || "";
    } else {
      return false;
    }
    if (!directory || !provider || !model) return false;
    const modelKey = `${directory}:${provider}:`;
    const models = state.models[modelKey]?.length
      ? state.models[modelKey]
      : await this.loadModels(directory, provider);
    const info = models.find((item) => item.id === model);
    const values = (info?.reasoningEfforts || []).filter(Boolean);
    if (!values.length) return false;
    const normalized = String(currentEffort || "high").toLowerCase();
    let index = values.findIndex((value) => String(value).toLowerCase() === normalized);
    if (index < 0) index = values.findIndex((value) => String(value).toLowerCase() === "high");
    const next = values[(index + 1 + values.length) % values.length];
    if (draftID) this.app.drafts.update(draftID, { reasoningEffort: next });
    if (sessionID) await this.set(sessionID, provider, model, next);
    this.app.notice(`Thinking effort: ${next}`);
    return true;
  }

  async loadModels(directory, provider = null, search = null) {
    return this.app.workspace.loadModels(directory, provider, search);
  }

  async loadProviders(directory = null) {
    return this.app.workspace.loadProviders(directory);
  }
}
