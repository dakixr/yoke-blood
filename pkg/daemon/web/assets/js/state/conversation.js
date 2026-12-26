// @ts-check

import { ApiError, api } from "../api/client.js";
import { errorMessage } from "../lib/errors.js";
import { completeMessageWindow, fetchOlderMessagePage } from "./message-pagination.js";
import { dedupeMessages, discardRemovedBranchAnchors, mergeLatestMessageSnapshot, mergeLiveToolSnapshot, messagesContainPrompt, reconcileLiveAssistants, reconcileLivePrompt, reconcileLiveTools } from "./message-snapshot.js";
import { messageCheckpoint, messageWindow } from "./message-window.js";
import { mergeServerSessionSummary } from "./optimistic-projections.js";
import { reconcilePendingSubmissions, updatePendingSubmission } from "./pending-submissions.js";
import { Prefetch } from "./prefetch.js";
import { mergeSessionSummary } from "./reducer.js";
import { store } from "./store.js";

const MESSAGE_REFRESH_MS = 180;
const INITIAL_MESSAGE_LIMIT = 50;
const MESSAGE_TAIL_LIMIT = 20;
const LIVE_RECONCILE_MS = 5000;
const MESSAGE_RECOVERY_MS = 30000;

/** The loaded part of each conversation, and keeping it up to date. */
export class Conversation {
  constructor(app) {
    this.app = app;
    this.generation = new Map();
    this.anchors = new Map();
    this.liveToolGeneration = new Map();
    this.reconciling = new Set();
    this.hiddenChanges = new Map();
    this.lastRecovery = new Map();
    this.catchingUp = new Map();
    this.prefetch = new Prefetch();
  }

  /** The connection starts over, so answers still on their way no longer count. */
  retire() {
    this.generation.clear();
    this.liveToolGeneration.clear();
    this.reconciling.clear();
    this.lastRecovery.clear();
    this.prefetch.clear();
  }

  /** Reads a session that is likely to open next. */
  prefetchSession(sessionID) {
    const state = store.getState();
    if (!sessionID || !state.connection.current || state.ui.selectedSessionID === sessionID) return;
    const data = state.sessionData[sessionID];
    if (data?.loading || data?.messageSnapshotLoaded) return;
    this.prefetchMessages(sessionID, { priority: "low" });
  }

  prefetchMessages(sessionID, options = {}) {
    this.prefetch.start(sessionID, () => api.messages(sessionID, { limit: INITIAL_MESSAGE_LIMIT, order: "desc" }, options));
  }

  async load(sessionID, { force = false, preserveHistory = false } = {}) {
    const ownsWorkspace = this.app.workspace.guard();
    const preserveTitle = this.app.captureTitleSnapshot();
    const lifecycleEpoch = this.app.lifecycleEpoch;
    const existing = store.getState().sessionData[sessionID];
    if (existing?.loading) return;
    if (existing?.loaded && existing?.messageSnapshotLoaded && (!force || preserveHistory)) {
      void this.app.delegation.refresh(sessionID);
      const changedWhileHidden = this.hiddenChanges.has(sessionID);
      await Promise.all([
        this.app.queue.refresh(sessionID), this.app.requests.refresh(sessionID),
        force || changedWhileHidden ? this.refresh(sessionID, { tail: true }) : Promise.resolve(),
      ]);
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
      if (force) await this.catchUp(sessionID, { after: existing.latestSeq || 0 });
      void this.app.submissions.recover(sessionID);
      return;
    }
    if (existing?.loaded) this.hiddenChanges.set(sessionID, {});
    const snapshotChange = this.hiddenChanges.get(sessionID);
    const loadGeneration = (this.generation.get(sessionID) || 0) + 1;
    this.generation.set(sessionID, loadGeneration);
    store.setState((state) => ({
      ...state,
      sessionData: { ...state.sessionData, [sessionID]: { ...state.sessionData[sessionID], loading: true } },
    }));
    try {
      const cachedSession = store.getState().sessions[sessionID] || null;
      const sessionPromise = cachedSession
        ? Promise.resolve({ data: cachedSession })
        : api.getSession(sessionID);
      // Paint the recent tail first. Older pages still fetch 100 entries.
      const messagesPromise = this.prefetch.take(sessionID) ?? api.messages(sessionID, { limit: INITIAL_MESSAGE_LIMIT, order: "desc" });
      const queueGeneration = this.app.queue.generation.get(sessionID) || 0;
      const [session, messages] = await Promise.all([sessionPromise, messagesPromise]);
      if (this.app.lifecycleEpoch !== lifecycleEpoch || this.generation.get(sessionID) !== loadGeneration) return;
      store.setState((state) => {
        const current = state.sessionData[sessionID] || {};
        const loadedMessages = [...messages.data].reverse();
        const live = discardRemovedBranchAnchors(current, loadedMessages, { complete: !messages.cursor?.next });
        const activeTurnID = state.active[sessionID]?.turnID ?? null;
        const mergedSession = mergeServerSessionSummary(
          state.sessions[sessionID],
          preserveTitle(cachedSession || !ownsWorkspace() ? state.sessions[sessionID] || session.data : session.data),
          this.app.queue.serverRevisions,
        );
        return {
          ...mergeSessionSummary(state, mergedSession),
          sessionData: {
            ...state.sessionData,
            [sessionID]: {
              ...reconcilePendingSubmissions(live, loadedMessages),
              loaded: true,
              loading: false,
              loadError: null,
              messageSnapshotLoaded: true,
              latestSeq: Math.max(current.latestSeq || 0, messages.snapshotSeq || 0),
              messages: loadedMessages,
              livePrompt: reconcileLivePrompt(current.livePrompt, loadedMessages),
              liveAssistants: reconcileLiveAssistants(live.liveAssistants || {}, loadedMessages, activeTurnID),
              liveTools: reconcileLiveTools(live.liveTools || {}, loadedMessages, activeTurnID),
              messageCursor: messages.cursor?.next || null,
              messageCheckpoints: messageCheckpoint(loadedMessages, messages.cursor?.next || null),
              historyTruncated: Boolean(messages.cursor?.next),
              hasNewerMessages: false,
              loadingOlder: false,
            },
          },
        };
      });
      if (this.hiddenChanges.get(sessionID) === snapshotChange) {
        this.hiddenChanges.delete(sessionID);
      }
      void this.app.delegation.refresh(sessionID);
      const promptGeneration = this.app.submissions.generation.get(sessionID) || 0;
      void api.queue(sessionID, { view: store.getState().ui.selectedSessionID === sessionID ? "browser" : undefined }).then((response) => {
        if (
          this.app.lifecycleEpoch === lifecycleEpoch &&
          this.generation.get(sessionID) === loadGeneration
        ) {
          this.app.queue.installServer(sessionID, response.data, queueGeneration, promptGeneration);
        }
      }).catch(() => {});
      void this.app.requests.refresh(sessionID, {
        owns: () => this.generation.get(sessionID) === loadGeneration,
      }).catch(() => {});
      // Also brings a prefetched page up to date.
      await this.catchUp(sessionID);
      void this.app.submissions.recover(sessionID);
      if (this.app.lifecycleEpoch === lifecycleEpoch && this.hiddenChanges.has(sessionID) &&
          store.getState().ui.selectedSessionID === sessionID) {
        this.scheduleRefresh(sessionID, MESSAGE_REFRESH_MS);
      }
    } catch (error) {
      if (this.app.lifecycleEpoch !== lifecycleEpoch || this.generation.get(sessionID) !== loadGeneration) return;
      store.setState((state) => ({
        ...state,
        sessionData: { ...state.sessionData, [sessionID]: { ...state.sessionData[sessionID], loading: false, loadError: error?.name === "AbortError" ? null : errorMessage(error) } },
      }));
      if (error?.name === "AbortError") return;
      throw error;
    }
  }

  async loadOlder(sessionID) {
    const data = store.getState().sessionData[sessionID];
    if (!data?.messageCursor || data.loadingOlder) return;
    const startingCursor = data.messageCursor;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    const generation = (this.generation.get(sessionID) || 0) + 1;
    this.generation.set(sessionID, generation);
    const owns = () => this.app.lifecycleEpoch === lifecycleEpoch && this.generation.get(sessionID) === generation;
    store.setState((state) => ({
      ...state,
      sessionData: { ...state.sessionData, [sessionID]: { ...state.sessionData[sessionID], loadingOlder: true } },
    }));
    try {
      const page = await fetchOlderMessagePage({
        cursor: startingCursor,
        messages: data.messages || [],
        fetchPage: (cursor) => api.messages(sessionID, { limit: 100, order: "desc", cursor }),
        fetchLatest: () => api.messages(sessionID, { limit: 100, order: "desc" }),
        owns,
      });
      if (!owns() || !page) return;
      const currentBeforeApply = store.getState().sessionData[sessionID];
      if (!page.replacementMessages && currentBeforeApply?.messageCursor !== startingCursor) {
        store.setState((state) => ({
          ...state,
          sessionData: { ...state.sessionData, [sessionID]: { ...state.sessionData[sessionID], loadingOlder: false } },
        }));
        return;
      }
      let addedCount = 0;
      store.setState((state) => ({
        ...state,
        sessionData: (() => {
          const current = state.sessionData[sessionID] || {};
          const base = page.replacementMessages || current.messages || [];
          const baseIDs = new Set(base.map((message) => message?.id).filter(Boolean));
          const uniqueOlder = page.olderMessages.filter((message) => !baseIDs.has(message.id));
          addedCount = uniqueOlder.length;
          const combined = dedupeMessages([...uniqueOlder, ...base]);
          const rebased = Boolean(page.replacementMessages);
          const checkpoints = rebased ? [] : (current.messageCheckpoints || []);
          const window = messageWindow(combined, [
            ...checkpoints, ...messageCheckpoint(uniqueOlder, page.nextCursor),
          ], { preferOlder: true });
          const messages = window.messages;
          const activeTurnID = state.active[sessionID]?.turnID ?? null;
          const hasNewerMessages = (rebased ? false : current.hasNewerMessages) || window.droppedNewer;
          const live = discardRemovedBranchAnchors(current, messages, { complete: !page.nextCursor && !hasNewerMessages });
          return {
            ...state.sessionData,
            [sessionID]: {
              ...reconcilePendingSubmissions(live, messages),
              latestSeq: rebased
                ? Math.max(current.latestSeq || 0, page.replacementSnapshotSeq || 0)
                : current.latestSeq,
              messages,
              livePrompt: rebased ? reconcileLivePrompt(current.livePrompt, messages) : current.livePrompt,
              liveAssistants: rebased || live !== current
                ? reconcileLiveAssistants(live.liveAssistants || {}, messages, activeTurnID)
                : current.liveAssistants,
              liveTools: rebased || live !== current
                ? reconcileLiveTools(live.liveTools || {}, messages, activeTurnID)
                : current.liveTools,
              failedPrompts: rebased
                ? (current.failedPrompts || []).filter((prompt) => !messagesContainPrompt(messages, prompt))
                : current.failedPrompts,
              messageCursor: page.nextCursor,
              messageCheckpoints: window.checkpoints,
              historyTruncated: Boolean(page.nextCursor),
              hasNewerMessages,
              loadingOlder: false,
            },
          };
        })(),
      }));
      if (this.hiddenChanges.has(sessionID) && store.getState().ui.selectedSessionID === sessionID) {
        this.scheduleRefresh(sessionID, MESSAGE_REFRESH_MS);
      }
      return {
        addedCount,
        recoveredCursor: page.recoveredCursor,
        skippedDuplicatePages: page.duplicatePages,
      };
    } catch (error) {
      if (!owns()) return;
      store.setState((state) => ({
        ...state,
        sessionData: { ...state.sessionData, [sessionID]: { ...state.sessionData[sessionID], loadingOlder: false } },
      }));
      throw error;
    }
  }

  async loadLatest(sessionID) {
    return this.refresh(sessionID, { reset: true });
  }

  async refresh(sessionID, { tail = false, reset = false } = {}) {
    const sessionData = store.getState().sessionData[sessionID];
    if (!sessionData?.loaded || sessionData.loading) return;
    if (sessionData.loadingOlder && !reset) {
      this.hiddenChanges.set(sessionID, {});
      return;
    }
    const browsingHistory = sessionData.hasNewerMessages && !reset;
    // A later event or read replaces this marker, so an older snapshot cannot clear it.
    const refreshChange = {};
    this.hiddenChanges.set(sessionID, refreshChange);
    const generation = (this.generation.get(sessionID) || 0) + 1;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.generation.set(sessionID, generation);
    if (sessionData.loadingOlder) this.app.setSessionField(sessionID, "loadingOlder", false);
    let response = await api.messages(sessionID, { limit: reset ? INITIAL_MESSAGE_LIMIT : tail || browsingHistory ? MESSAGE_TAIL_LIMIT : 100, order: "desc" }, {
      priority: store.getState().ui.selectedSessionID === sessionID ? "high" : "low",
    });
    if (
      this.app.lifecycleEpoch !== lifecycleEpoch ||
      this.generation.get(sessionID) !== generation
    ) return;
    if (browsingHistory) {
      const latest = [...response.data].reverse();
      store.setState((state) => {
        const current = state.sessionData[sessionID] || {};
        const activeTurnID = state.active[sessionID]?.turnID ?? null;
        return { ...state, sessionData: { ...state.sessionData, [sessionID]: {
          ...current,
          liveAssistants: reconcileLiveAssistants(current.liveAssistants || {}, latest, activeTurnID),
          liveTools: reconcileLiveTools(current.liveTools || {}, latest, activeTurnID),
        } } };
      });
      if (this.hiddenChanges.get(sessionID) === refreshChange) this.hiddenChanges.delete(sessionID);
      return;
    }
    if (!reset) {
      response = await completeMessageWindow({
        response,
        messages: sessionData.messages || [],
        fetchPage: (cursor) => api.messages(sessionID, { limit: 100, order: "desc", cursor }),
        fetchLatest: () => api.messages(sessionID, { limit: MESSAGE_TAIL_LIMIT, order: "desc" }),
        owns: () => this.app.lifecycleEpoch === lifecycleEpoch && this.generation.get(sessionID) === generation,
      });
      if (!response || this.app.lifecycleEpoch !== lifecycleEpoch || this.generation.get(sessionID) !== generation) return;
    }
    const latest = [...response.data].reverse();
    const anchor = this.anchors.get(sessionID);
    const preserveAnchor = !reset && response.replaceHistory && anchor &&
      sessionData.messages?.some((message) => message.id === anchor);
    const replaceHistory = reset || (response.replaceHistory && !preserveAnchor) || false;
    store.setState((state) => {
      const current = state.sessionData[sessionID] || {};
      if (preserveAnchor) return {
        ...state,
        sessionData: { ...state.sessionData, [sessionID]: { ...current, hasNewerMessages: true, loadingOlder: false } },
      };
      const livePrompt = current.livePrompt;
      const coversStart = !current.messages?.length || latest.some((message) => message.id === current.messages[0].id);
      const combined = replaceHistory ? dedupeMessages(latest) : mergeLatestMessageSnapshot(current.messages || [], latest);
      const checkpoints = replaceHistory ? [] : (current.messageCheckpoints || messageCheckpoint(current.messages || [], current.messageCursor || null));
      const incomingCheckpoints = response.checkpoints || messageCheckpoint(latest, response.cursor?.next || null);
      const window = messageWindow(combined, [...checkpoints, ...incomingCheckpoints], {
        anchor: reset ? null : this.anchors.get(sessionID),
      });
      const messages = window.messages;
      const oldestCheckpoint = window.checkpoints.findLast((point) => point.id === messages[0]?.id);
      const cursor = oldestCheckpoint ? oldestCheckpoint.cursor : coversStart ? response.cursor?.next || null : current.messageCursor || null;
      const hasNewerMessages = window.droppedNewer;
      const activeTurnID = state.active[sessionID]?.turnID ?? null;
      const live = discardRemovedBranchAnchors(current, messages, { complete: !cursor && !hasNewerMessages });
      return {
        ...state,
        sessionData: {
          ...state.sessionData,
          [sessionID]: {
            ...reconcilePendingSubmissions(live, messages),
            messageSnapshotLoaded: true,
            latestSeq: Math.max(current.latestSeq || 0, response.snapshotSeq || 0),
            messages,
            messageCursor: cursor,
            messageCheckpoints: window.checkpoints,
            historyTruncated: Boolean(cursor) || window.droppedOlder,
            hasNewerMessages,
            loadingOlder: false,
            liveAssistants: reconcileLiveAssistants(live.liveAssistants || {}, messages, activeTurnID),
            liveTools: reconcileLiveTools(live.liveTools || {}, messages, activeTurnID),
            livePrompt: reconcileLivePrompt(livePrompt, messages),
            failedPrompts: (current.failedPrompts || []).filter(
              (prompt) => !messagesContainPrompt(messages, prompt),
            ),
          },
        },
      };
    });
    if (this.hiddenChanges.get(sessionID) === refreshChange) {
      this.hiddenChanges.delete(sessionID);
    }
  }

  setAnchor(sessionID, messageID) {
    if (messageID) this.anchors.set(sessionID, messageID);
    else this.anchors.delete(sessionID);
  }

  async refreshLiveTools(sessionID) {
    const runtime = store.getState().active[sessionID];
    if (!runtime?.turnID) return;
    const turnID = runtime.turnID;
    const observedRevisions = new Map(Object.entries(store.getState().sessionData[sessionID]?.liveTools || {})
      .map(([id, call]) => [id, call.callRevision || 0]));
    const generation = (this.liveToolGeneration.get(sessionID) || 0) + 1;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.liveToolGeneration.set(sessionID, generation);
    const owns = () => this.app.lifecycleEpoch === lifecycleEpoch &&
      this.liveToolGeneration.get(sessionID) === generation &&
      store.getState().active[sessionID]?.turnID === turnID;
    const response = await api.toolCalls(sessionID, { turnID, limit: 100, view: "summary" }, {
      priority: store.getState().ui.selectedSessionID === sessionID ? "high" : "low",
    });
    if (!owns()) return;
    store.setState((state) => {
      const current = state.sessionData[sessionID] || {};
      if (state.active[sessionID]?.turnID !== turnID) return state;
      const merged = mergeLiveToolSnapshot(current, response.data || [], observedRevisions);
      let observed = current;
      for (const call of response.data || []) {
        if (call.inputID) observed = updatePendingSubmission(observed, call.inputID, { status: "active" });
      }
      const liveTools = reconcileLiveTools(
        merged.liveTools,
        current.messages || [],
        turnID,
      );
      return {
        ...state,
        sessionData: {
          ...state.sessionData,
          [sessionID]: { ...observed, ...merged, liveTools },
        },
      };
    });
  }

  scheduleRefresh(sessionID, delay) {
    this.hiddenChanges.set(sessionID, {});
    if (store.getState().ui.selectedSessionID !== sessionID || globalThis.document?.visibilityState === "hidden") {
      return;
    }
    this.app.schedule(`messages:${sessionID}`, delay, () => {
      if (globalThis.document?.visibilityState === "hidden") return;
      if (store.getState().ui.selectedSessionID !== sessionID) return;
      if (!this.hiddenChanges.has(sessionID)) return;
      return this.refresh(sessionID, { tail: true });
    });
  }

  scheduleReconcile(sessionID) {
    if (this.app.streamIsHealthy()) return;
    if (globalThis.document?.visibilityState === "hidden") return;
    if (store.getState().ui.selectedSessionID !== sessionID) return;
    const key = `live-reconcile:${sessionID}`;
    if (this.app.refreshTimers.has(key) || this.reconciling.has(sessionID)) return;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.app.schedule(key, LIVE_RECONCILE_MS, async () => {
      if (this.app.lifecycleEpoch !== lifecycleEpoch) return;
      if (this.app.streamIsHealthy()) return;
      if (globalThis.document?.visibilityState === "hidden") return;
      if (store.getState().ui.selectedSessionID !== sessionID) return;
      if (store.getState().active[sessionID]?.state !== "running") return;
      this.reconciling.add(sessionID);
      try {
        await this.refreshLiveTools(sessionID);
        if (this.app.lifecycleEpoch !== lifecycleEpoch) return;
        if (store.getState().ui.selectedSessionID !== sessionID) return;
        const lastRecovery = this.lastRecovery.get(sessionID) || 0;
        if (Date.now() - lastRecovery >= MESSAGE_RECOVERY_MS) {
          this.lastRecovery.set(sessionID, Date.now());
          await this.refresh(sessionID, { tail: true });
        }
      } finally {
        if (this.app.lifecycleEpoch === lifecycleEpoch) {
          this.reconciling.delete(sessionID);
          this.scheduleReconcile(sessionID);
        }
      }
    });
  }

  async catchUp(sessionID, { after: startingSeq, recovery = null } = {}) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    if (!recovery) {
      if (this.catchingUp.get(sessionID)?.epoch === lifecycleEpoch) return;
      recovery = { epoch: lifecycleEpoch, background: false };
      this.catchingUp.set(sessionID, recovery);
    }
    const owns = () => this.app.lifecycleEpoch === lifecycleEpoch && this.catchingUp.get(sessionID) === recovery;
    if (!owns()) return;
    const after = startingSeq ?? store.getState().sessionData[sessionID]?.latestSeq ?? 0;
    let response;
    try { response = await api.history(sessionID, after, 200); }
    catch (error) {
      if (owns()) this.catchingUp.delete(sessionID);
      if (error instanceof ApiError && error.status === 404) return;
      throw error;
    }
    if (!owns()) return;
    this.app.applyEvents(response.data, { reconcileSnapshots: true });
    if (!response.hasMore) {
      this.catchingUp.delete(sessionID);
      if (recovery.background) {
        // Live events can arrive between replay pages. Restore current snapshots
        // after the backlog drains rather than leaving an older replay state.
        this.app.schedule(`history-reconcile:${sessionID}`, 0, () => {
          if (this.app.lifecycleEpoch === lifecycleEpoch) this.app.requestResync(false, { silent: true });
        });
      }
      return;
    }
    const next = response.data.at(-1)?.durable?.seq || after;
    if (next <= after) {
      this.catchingUp.delete(sessionID);
      throw new Error("Event history did not advance.");
    }
    // Yield between bounded reads so a large event backlog cannot block chat paint.
    recovery.background = true;
    this.app.schedule(`history:${sessionID}`, 0, () => this.catchUp(sessionID, { after: next, recovery }));
  }
}
