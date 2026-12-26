// @ts-check

import { api } from "../api/client.js";
import { reducePublicEvent } from "./reducer.js";
import { store } from "./store.js";

/** Permissions and questions that wait for the user. */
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
      const [permissions, questions] = await Promise.all([api.permissions(sessionID), api.questions(sessionID)]);
      if (this.app.lifecycleEpoch !== lifecycleEpoch || !owns()) return;
      if ((this.generation.get(sessionID) || 0) !== generation) return;
      this.install(sessionID, permissions.data, questions.data, [...read.events.values()]);
    } finally {
      this.reads.delete(read);
    }
  }

  install(sessionID, permissions, questions, events = []) {
    store.setState((state) => {
      let next = {
        ...state,
        attention: {
          ...state.attention,
          [sessionID]: { permissions: permissions.length, questions: questions.length },
        },
        sessionData: {
          ...state.sessionData,
          [sessionID]: { ...state.sessionData[sessionID], permissions, questions },
        },
      };
      for (const event of events) next = reducePublicEvent(next, event);
      return next;
    });
  }

  async replyPermission(sessionID, requestID, reply, message = null) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.resolveNow(sessionID, "permissions", requestID);
    try {
      await api.replyPermission(sessionID, requestID, { reply, message: message || null });
    } catch (error) {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refresh(sessionID).catch(() => {});
      throw error;
    }
  }

  async replyQuestion(sessionID, requestID, answers) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.resolveNow(sessionID, "questions", requestID);
    try {
      await api.replyQuestion(sessionID, requestID, answers);
    } catch (error) {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refresh(sessionID).catch(() => {});
      throw error;
    }
  }

  async rejectQuestion(sessionID, requestID) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.resolveNow(sessionID, "questions", requestID);
    try {
      await api.rejectQuestion(sessionID, requestID);
    } catch (error) {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refresh(sessionID).catch(() => {});
      throw error;
    }
  }

  resolveNow(sessionID, field, requestID) {
    this.generation.set(
      sessionID,
      (this.generation.get(sessionID) || 0) + 1,
    );
    const data = store.getState().sessionData[sessionID] || {};
    const permissions = field === "permissions"
      ? (data.permissions || []).filter((item) => item.id !== requestID)
      : data.permissions || [];
    const questions = field === "questions"
      ? (data.questions || []).filter((item) => item.id !== requestID)
      : data.questions || [];
    this.install(sessionID, permissions, questions);
  }
}
