// @ts-check

import { ApiError, api } from "../api/client.js";
import { errorMessage } from "../lib/errors.js";
import { hydrateActivePrompt } from "./message-snapshot.js";
import { applyQueueOperations, queueSummary } from "./optimistic-projections.js";
import { updatePendingSubmission } from "./pending-submissions.js";
import { store } from "./store.js";

/** Pending prompts: edits show at once and are checked against the daemon's revision. */
export class QueueEdits {
  constructor(app) {
    this.app = app;
    this.chains = new Map();
    this.serverRevisions = new Map();
    this.generation = new Map();
    this.pending = new Map();
    this.recoveries = new Map();
    this.acknowledged = new Map();
  }

  /** The connection starts over, so answers still on their way no longer count. */
  retire() {
    for (const sessionID of this.recoveries.keys()) this.app.setSessionField(sessionID, "queueRecoveryPending", false);
    this.chains.clear();
    this.serverRevisions.clear();
    this.generation.clear();
    this.pending.clear();
    this.recoveries.clear();
    this.acknowledged.clear();
  }

  install(sessionID, queue, { authoritative = true, hydrateActive = true } = {}) {
    if (authoritative) this.serverRevisions.set(sessionID, queue.revision || 0);
    store.setState((state) => {
      let data = authoritative && hydrateActive && Object.hasOwn(queue, "activeInput")
        ? hydrateActivePrompt(state.sessionData[sessionID] || {}, queue.activeInput)
        : state.sessionData[sessionID] || {};
      for (const item of queue.items || []) {
        if (data.pendingSubmissions?.[item.id] && !["active", "settled"].includes(data.pendingSubmissions[item.id].status)) data = updatePendingSubmission(data, item.id, {
          ...(authoritative ? { status: "accepted" } : {}),
          prompt: item.prompt ?? data.pendingSubmissions[item.id].prompt,
          delivery: item.delivery ?? data.pendingSubmissions[item.id].delivery,
          paused: Boolean(item.paused),
        });
      }
      return {
        ...state,
        sessions: state.sessions[sessionID]
          ? { ...state.sessions, [sessionID]: { ...state.sessions[sessionID], queue: queueSummary(queue) } }
          : state.sessions,
        sessionData: { ...state.sessionData, [sessionID]: { ...data, queue } },
      };
    });
  }

  installServer(sessionID, queue, requestGeneration = null, promptGeneration = null) {
    // Releasing a recovery hold does not change the queue revision. An older
    // GET or PATCH response must not restore a hold we already acknowledged.
    if (queue.recovery && this.acknowledged.get(sessionID)?.has(queue.recovery.id)) return;
    const incomingRevision = queue.revision || 0;
    const knownRevision = this.serverRevisions.get(sessionID) || 0;
    if (incomingRevision < knownRevision) return;
    this.serverRevisions.set(sessionID, incomingRevision);
    const pending = this.pending.get(sessionID) || [];
    let visible = queue;
    for (const mutation of pending) visible = applyQueueOperations(visible, mutation.operations);
    if (pending.length) {
      visible = { ...visible, revision: (queue.revision || 0) + pending.length };
      this.install(sessionID, visible, { authoritative: false });
      return;
    }
    if (
      requestGeneration !== null &&
      (this.generation.get(sessionID) || 0) !== requestGeneration
    ) return;
    this.install(sessionID, queue, { hydrateActive: promptGeneration === null ||
      (this.app.submissions.generation.get(sessionID) || 0) === promptGeneration });
  }

  async refresh(sessionID) {
    if (!store.getState().sessionData[sessionID]?.loaded) return;
    const generation = this.generation.get(sessionID) || 0;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    const promptGeneration = this.app.submissions.generation.get(sessionID) || 0;
    const response = await api.queue(sessionID, { view: store.getState().ui.selectedSessionID === sessionID ? "browser" : undefined });
    if (this.app.lifecycleEpoch !== lifecycleEpoch) return;
    this.installServer(sessionID, response.data, generation, promptGeneration);
  }

  async edit(sessionID, operations) {
    const queue = store.getState().sessionData[sessionID]?.queue;
    if (!queue) return;
    const generation = (this.generation.get(sessionID) || 0) + 1;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.generation.set(sessionID, generation);
    const pending = this.pending.get(sessionID) || [];
    if (!this.serverRevisions.has(sessionID)) {
      this.serverRevisions.set(
        sessionID,
        Math.max(0, (queue.revision || 0) - pending.length),
      );
    }
    const mutation = { generation, operations, lifecycleEpoch };
    this.pending.set(sessionID, [...pending, mutation]);
    this.install(
      sessionID,
      {
        ...applyQueueOperations(queue, operations),
        revision: (queue.revision || 0) + 1,
      },
      { authoritative: false },
    );

    const prior = this.chains.get(sessionID) || Promise.resolve();
    const task = prior.catch(() => {}).then(async () => {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      const expectedRevision = this.serverRevisions.get(sessionID) || 0;
      try {
        const response = await api.patchQueue(sessionID, { expectedRevision, operations });
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        const remaining = (this.pending.get(sessionID) || [])
          .filter((item) => item.generation !== generation);
        if (remaining.length) this.pending.set(sessionID, remaining);
        else this.pending.delete(sessionID);
        this.installServer(sessionID, response.data);
        return response.data;
      } catch (error) {
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        const remaining = (this.pending.get(sessionID) || [])
          .filter((item) => item.generation !== generation);
        if (remaining.length) this.pending.set(sessionID, remaining);
        else this.pending.delete(sessionID);
        try {
          const refreshed = await api.queue(sessionID);
          if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
          this.installServer(sessionID, refreshed.data);
        } catch {
          // A later SSE/resync will reconcile if the recovery read also fails.
        }
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        if (error instanceof ApiError && error.code === "queue_revision_conflict") {
          this.app.notice("Queue changed elsewhere. Refreshed the current order.");
          return null;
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

  async resume(sessionID) {
    try { this.installServer(sessionID, (await api.resumeQueue(sessionID)).data); }
    catch (error) { this.app.notice(errorMessage(error)); }
  }

  async recover(sessionID, holdID) {
    const state = store.getState();
    const recovery = state.sessionData[sessionID]?.queue?.recovery;
    if (!state.connection.current || !recovery || !holdID || recovery.id !== holdID || this.recoveries.has(sessionID)) return null;
    if (recovery.interruptedInputIDs?.length && !window.confirm(
      "Interrupted command outcomes are unknown. Check external effects first. This resumes saved queued work only. It does not retry the interrupted prompt. Continue?",
    )) return null;
    const request = { lifecycleEpoch: this.app.lifecycleEpoch, holdID };
    this.recoveries.set(sessionID, request);
    this.app.setSessionField(sessionID, "queueRecoveryPending", true);
    try {
      const response = await api.recoverQueue(sessionID, holdID);
      if (!this.app.ownsLifecycle(request.lifecycleEpoch)) return null;
      if (response.data.recovery?.id !== holdID) {
        const acknowledged = this.acknowledged.get(sessionID) || new Set();
        acknowledged.add(holdID);
        this.acknowledged.set(sessionID, acknowledged);
      }
      // Another restart may have installed a new hold while this request ran.
      if (store.getState().sessionData[sessionID]?.queue?.recovery?.id !== holdID) return null;
      this.installServer(sessionID, response.data);
      return response.data;
    } catch (error) {
      if (this.app.ownsLifecycle(request.lifecycleEpoch)) this.app.notice(errorMessage(error));
      return null;
    } finally {
      if (this.recoveries.get(sessionID) === request) {
        this.recoveries.delete(sessionID);
        this.app.setSessionField(sessionID, "queueRecoveryPending", false);
      }
    }
  }
}
