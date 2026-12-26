// @ts-check

import { api } from "../api/client.js";
import { reducePublicEvent } from "./reducer.js";
import { store } from "./store.js";

/** Permissions that wait for the user. */
export class HumanRequests {
  constructor(app) {
    this.app = app;
    this.generation = new Map();
    this.reads = new Set();
  }

  /** The connection starts over, so answers still on their way no longer count. */
  retire() {
    this.generation.clear();
    this.reads.clear();
  }

  async refresh(sessionID, { owns = () => true } = {}) {
    const generation = this.generation.get(sessionID) || 0;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    const read = { sessionID, events: new Map() };
    this.reads.add(read);
    try {
      const permissions = await api.permissions(sessionID);
      if (this.app.lifecycleEpoch !== lifecycleEpoch || !owns()) return;
      if ((this.generation.get(sessionID) || 0) !== generation) return;
      this.install(sessionID, permissions.data, [...read.events.values()]);
    } finally {
      this.reads.delete(read);
    }
  }

  install(sessionID, permissions, events = []) {
    store.setState((state) => {
      let next = {
        ...state,
        attention: {
          ...state.attention,
          [sessionID]: { permissions: permissions.length, questions: 0 },
        },
        sessionData: {
          ...state.sessionData,
          [sessionID]: { ...state.sessionData[sessionID], permissions, questions: [] },
        },
      };
      for (const event of events) next = reducePublicEvent(next, event);
      return next;
    });
  }

  async replyPermission(sessionID, requestID, reply, message = null) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.resolveNow(sessionID, requestID);
    try {
      await api.replyPermission(sessionID, requestID, { reply, message: message || null });
    } catch (error) {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refresh(sessionID).catch(() => {});
      throw error;
    }
  }

  resolveNow(sessionID, requestID) {
    this.generation.set(
      sessionID,
      (this.generation.get(sessionID) || 0) + 1,
    );
    const data = store.getState().sessionData[sessionID] || {};
    const permissions = (data.permissions || []).filter((item) => item.id !== requestID);
    this.install(sessionID, permissions);
  }
}
