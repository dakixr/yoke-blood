// @ts-check

import { expandPastes } from "../lib/pastes.js";
import { rememberCommand } from "./recent-commands.js";
import { ApiError, api } from "../api/client.js";
import { SseClient } from "../api/sse.js";
import { InspectorStateController } from "../inspector/state/controller.js";
import { backInspector, loadInspectorFile, openInspector } from "../inspector/state/navigation.js";
import { randomUUID } from "../lib/id.js";
import { currentRoute, draftPath, navigate, sessionPath } from "../router/router.js";
import { effectiveAssistantPhase, projectedMessageText } from "../lib/messages.js";
import { defaultProvider } from "../session/model-picker-logic.js";
import { mergeRecoveredDraft } from "../session/composer/draft-recovery.js";
import {
  readDone,
  readDrafts,
  readReviewed,
  readToken,
  writeDone,
  writeDrafts,
  writeReviewed,
  writeToken,
} from "./local-state.js";
import { completeMessageWindow, fetchOlderMessagePage } from "./message-pagination.js";
import { messageCheckpoint, messageWindow } from "./message-window.js";
import { anchorLiveItems, liveItemBoundary, reconcilePendingSubmissions, removePendingSubmission, turnBoundaryKey, updatePendingSubmission } from "./pending-submissions.js";
import { transitionInput } from "./input-lifecycle.js";
import { BrowserLifecycle } from "./lifecycle.js";
import { installActiveSnapshot, mergeSessionSummary, reducePublicEvent } from "./reducer.js";
import {
  applyQueueOperations,
  installSessionLists,
  installSessionSummary,
  mergeServerSessionSummary,
  optimisticSessionPatch,
  queueSummary,
  restoreSessionSummary,
} from "./optimistic-projections.js";
import { adjacentSidebarSessionID, sidebarSessionGroups } from "./session-order.js";
import { patchSession } from "./session/metadata.js";
import { DEFAULT_PREFERENCES, normalizePreferences, writePreferences } from "./preferences.js";
import { clearImageUploads, imageUploadEntries } from "./image-uploads.js";
import { updateSessionComposerDraft } from "./session-composer-drafts.js";
import { restoreImageDrafts } from "../lib/image-references.js";
import { store } from "./store.js";
import { WorkspaceController } from "./workspace/controller.js";
import { DelegationController } from "./delegation.js";
import { Prefetch } from "./prefetch.js";
import { BackgroundReads } from "./background-reads.js";
import { CompletionSound } from "./completion-sound.js";

const MESSAGE_REFRESH_MS = 180;
const SUMMARY_REFRESH_MS = 250;
const INITIAL_MESSAGE_LIMIT = 50;
const MESSAGE_TAIL_LIMIT = 20;
const LIVE_RECONCILE_MS = 5000;
const MESSAGE_RECOVERY_MS = 30000;

export class AppController {
  constructor() {
    this.sse = null;
    this.bufferEvents = true;
    this.eventBuffer = [];
    this.bootstrapping = false;
    this.resyncing = false;
    this.bootstrapEpoch = null;
    this.resyncEpoch = null;
    this.broadResyncPending = false;
    this.broadResyncSilent = true;
    this.resyncDisconnectSerial = 0;
    this.resyncInterrupted = false;
    this.resyncAwaitingStream = false;
    this.messageRefreshGeneration = new Map();
    this.visibleMessageAnchors = new Map();
    this.historyRecoveries = new Map();
    this.liveToolRefreshGeneration = new Map();
    this.liveReconcileRunning = new Set();
    this.hiddenMessageChanges = new Map();
    this.lastMessageRecovery = new Map();
    this.optimisticSessionGeneration = new Map();
    this.titleMutationGeneration = new Map();
    this.titleRequests = new Map();
    this.sessionMutationChains = new Map();
    this.sessionPendingMutations = new Map();
    this.queueMutationChains = new Map();
    this.queueServerRevisions = new Map();
    this.queueMutationGeneration = new Map();
    this.queuePendingMutations = new Map();
    this.queueRecoveryRequests = new Map();
    this.acknowledgedRecoveryIDs = new Map();
    this.humanInputGeneration = new Map();
    this.humanInputReads = new Set();
    this.deferredResync = null;
    this.promptSnapshotGeneration = new Map();
    this.searchGeneration = 0;
    this.selectionGeneration = new Map();
    this.selectionMutationChains = new Map();
    this.pendingSelections = new Map();
    this.draftDefaultLoads = new Map();
    this.draftDefaultCancels = new Map();
    this.bootstrapExtras = null;
    this.toolMutationChains = new Map();
    this.toolMutationGeneration = new Map();
    this.mcpMutationChains = new Map();
    this.mcpMutationGeneration = new Map();
    this.pendingLiveEvents = new Map();
    this.locationReads = new BackgroundReads();
    this.liveFrame = null;
    this.routeHandler = () => void this.applyRoute();
    this.visibilityHandler = () => this.onVisibilityChange();
    this.inspectorState = new InspectorStateController({
      lifecycleEpoch: () => this.lifecycleEpoch,
      refreshMessages: (sessionID) => this.refreshMessages(sessionID, { reset: true }),
      notice: (message) => this.notice(message),
    });
    this.treeServerRevisions = this.inspectorState.treeServerRevisions;
    this.treePendingLabels = this.inspectorState.treePendingLabels;
    this.lifecycle = new BrowserLifecycle(this);
    this.refreshTimers = this.lifecycle.scheduler.timers;
    this.refreshTimerTasks = this.lifecycle.scheduler.tasks;
    this.workspace = new WorkspaceController(this);
    this.delegation = new DelegationController(this);
    this.prefetch = new Prefetch();
    this.completionSound = new CompletionSound({ api, getState: () => store.getState() });
  }

  get lifecycleEpoch() { return this.lifecycle?.epoch || 0; }

  async start() {
    this.completionSound.start();
    this.consumeURLToken();
    const token = readToken();
    if (token) api.setToken(token);
    store.setState((state) => ({
      ...state,
      drafts: restoreImageDrafts(readDrafts()),
      ui: { ...state.ui, doneUnreviewed: readDone() },
      auth: { ...state.auth, token },
    }));
    window.addEventListener("popstate", this.routeHandler);
    globalThis.document?.addEventListener("visibilitychange", this.visibilityHandler);
    await this.authenticateAndBootstrap();
  }

  stop() {
    this.completionSound.stop();
    window.removeEventListener("popstate", this.routeHandler);
    globalThis.document?.removeEventListener("visibilitychange", this.visibilityHandler);
    this.retireLifecycle({ stopStream: true });
  }

  retireLifecycle({ stopStream = false } = {}) {
    this.lifecycle.retire({ stopStream });
    for (const sessionID of this.queueRecoveryRequests.keys()) {
      this.setSessionField(sessionID, "queueRecoveryPending", false);
    }
    this.queueRecoveryRequests.clear();
    this.acknowledgedRecoveryIDs.clear();
  }

  ownsLifecycle(lifecycleEpoch) {
    return this.lifecycle.owns(lifecycleEpoch);
  }

  consumeURLToken() {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.startsWith("#") ? url.hash.slice(1) : url.hash);
    const token = fragment.get("token") || url.searchParams.get("token");
    if (!token) return;
    writeToken(token);
    fragment.delete("token");
    url.searchParams.delete("token");
    const hash = fragment.toString();
    history.replaceState({}, "", `${url.pathname}${url.search}${hash ? `#${hash}` : ""}`);
  }

  async authenticateAndBootstrap(token = readToken()) {
    this.retireLifecycle({ stopStream: true });
    const lifecycleEpoch = this.lifecycleEpoch;
    if (token) {
      api.setToken(token);
      writeToken(token);
    }
    store.setState((state) => ({
      ...state,
      connection: { ...state.connection, status: "connecting", error: null, current: false },
      auth: { ...state.auth, token: token || null },
    }));
    try {
      await api.request("/api/v1/health");
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      await api.capabilities();
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
    } catch (error) {
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      if (error instanceof ApiError && error.status === 401) {
        this.sse?.stop();
        store.setState((state) => ({
          ...state,
          auth: { required: true, token: null },
          connection: { ...state.connection, status: "auth", error: null, current: false },
        }));
        return;
      }
      this.fail(error);
      return;
    }
    if (this.lifecycleEpoch !== lifecycleEpoch) return;
    store.setState((state) => ({ ...state, auth: { required: false, token: token || null } }));
    await this.bootstrap();
  }

  async setToken(token) {
    api.setToken(token);
    writeToken(token);
    await this.authenticateAndBootstrap(token);
  }

  async bootstrap() {
    if (this.bootstrapping) return;
    this.retireLifecycle({ stopStream: true });
    this.resyncInterrupted = false;
    this.resyncAwaitingStream = false;
    const disconnectSerial = this.resyncDisconnectSerial;
    const lifecycleEpoch = this.lifecycleEpoch;
    this.bootstrapping = true;
    this.bootstrapEpoch = lifecycleEpoch;
    this.bufferEvents = true;
    this.eventBuffer = [];
    this.startSse();
    const preserveTitle = this.captureTitleSnapshot();
    let releaseExtras = null;
    try {
      const [capabilities, active, current, archived] = await Promise.all([
        api.capabilities(),
        api.activeSessions(),
        api.listSessions({ archived: false, limit: 100, order: "lastUserDesc" }),
        api.listSessions({ archived: true, limit: 30, order: "lastUserDesc" }),
      ]);
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      store.setState((state) => {
        const next = {
          ...installSessionLists(state,
            { ...current, data: current.data.map(preserveTitle) },
            { ...archived, data: archived.data.map(preserveTitle) },
            this.queueServerRevisions),
          capabilities: capabilities.data,
        };
        return installActiveSnapshot(next, active.data);
      });
      this.drainBufferedEvents();
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      this.bufferEvents = false;
      this.eventBuffer = [];
      const opensSavedSession = currentRoute().name === "session"
        || (currentRoute().name === "home" && current.data.length > 0);
      // New can be clicked while chat is loading. Own its defaults now, but
      // do not start catalog reads until the foreground route has settled.
      const ready = opensSavedSession
        ? new Promise((resolve) => { releaseExtras = resolve; }) : null;
      const extras = this.loadBootstrapExtras(lifecycleEpoch, ready);
      if (!opensSavedSession) await extras;
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      await this.applyRoute();
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      releaseExtras?.();
      releaseExtras = null;
      void this.resolveVisibleLocations();
      void this.refreshProcessLocalState();
      void this.delegation.loadVisible();
      this.persistDone();
      // An interrupted bootstrap must not enable sends from old stream snapshots.
      if (this.resyncDisconnectSerial !== disconnectSerial) {
        if (!this.resyncAwaitingStream) this.requestResync(true, { silent: true });
        return;
      }
      store.setState((state) => ({
        ...state,
        connection: { ...state.connection, status: "connected", current: true, error: null },
      }));
    } catch (error) {
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      this.retireLifecycle({ stopStream: true });
      if (error instanceof ApiError && error.status === 401) {
        store.setState((state) => ({ ...state, auth: { required: true, token: null } }));
      } else {
        this.fail(error);
      }
    } finally {
      releaseExtras?.();
      if (this.bootstrapEpoch === lifecycleEpoch) {
        this.bootstrapping = false;
        this.bootstrapEpoch = null;
        this.startPendingBroadResync();
      }
    }
  }

  async loadBootstrapExtras(lifecycleEpoch, ready = null) {
    const ownsWorkspace = this.workspace.guard();
    const install = async (field, read) => {
      try {
        const response = await read();
        if (!this.ownsLifecycle(lifecycleEpoch)) return;
        if (field === "recentLocations" && !ownsWorkspace()) return;
        store.setState((state) => ({ ...state, [field]: response.data }));
      } catch (error) {
        if (!this.ownsLifecycle(lifecycleEpoch)) return;
        if (error instanceof ApiError && error.status === 401) {
          this.retireLifecycle({ stopStream: true });
          store.setState((state) => ({
            ...state, auth: { required: true, token: null },
            connection: { ...state.connection, status: "auth", current: false },
          }));
        } else this.notice(errorMessage(error));
      }
    };
    // Workspace scans and catalogs must not gate chat opening.
    const load = () => this.ownsLifecycle(lifecycleEpoch) ? Promise.all([
      install("commands", () => api.commands()),
      install("recentLocations", () => api.recentLocations()),
      install("providers", () => api.providers()),
    ]) : Promise.resolve();
    const pending = ready ? ready.then(load) : load();
    this.bootstrapExtras = { epoch: lifecycleEpoch, pending };
    try { await pending; } finally {
      if (this.bootstrapExtras?.pending === pending) this.bootstrapExtras = null;
    }
  }

  startSse() {
    this.sse?.stop();
    const client = new SseClient({
      headers: () => api.headers(),
      onEvent: (event) => {
        if (this.sse === client) this.receiveEvent(event);
      },
      onState: (status, error) => {
        if (this.sse === client) this.onStreamState(status, error);
      },
    });
    this.sse = client;
    client.start();
  }

  onStreamState(status, error) {
    if (status === "connected") {
      this.resyncAwaitingStream = false;
      store.setState((state) => ({ ...state, connection: { ...state.connection, streamHealthy: true } }));
      return;
    }
    if (status === "disconnected" && (this.resyncing || this.bootstrapping)) {
      this.resyncDisconnectSerial += 1;
      this.resyncInterrupted = true;
      this.resyncAwaitingStream = true;
    }
    if (status === "connecting" && store.getState().connection.current) return;
    store.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        status,
        current: false,
        streamHealthy: false,
        error: error || state.connection.error,
      },
    }));
    if (status === "disconnected") {
      const id = store.getState().ui.selectedSessionID;
      if (id) this.scheduleLiveReconcile(id);
    }
  }

  receiveEvent(event) {
    if (event.type.startsWith("server.")) {
      this.applyEvents([event]);
      return;
    }
    if (this.bufferEvents) {
      this.eventBuffer.push(event);
      return;
    }
    if (!event.durable && ["session.compaction.delta", "session.context.updated"].includes(event.type)) {
      this.pendingLiveEvents.set(liveEventCoalesceKey(event), event);
      if (this.liveFrame === null) {
        const lifecycleEpoch = this.lifecycleEpoch;
        this.liveFrame = requestAnimationFrame(() => {
          if (this.lifecycleEpoch !== lifecycleEpoch) return;
          const events = [...this.pendingLiveEvents.values()];
          this.pendingLiveEvents.clear();
          this.liveFrame = null;
          this.applyEvents(events);
        });
      }
      return;
    }
    if (event.type === "session.context.updated" && event.durable) {
      // The journal snapshot is newer than any live usage still in this frame.
      this.pendingLiveEvents.delete(liveEventCoalesceKey(event));
    }
    this.applyEvents([event]);
    this.completionSound.onEvent(event);
  }

  applyEvents(events, { reconcileSnapshots = false } = {}) {
    const applied = [];
    store.setState((state) => {
      let next = state;
      for (const event of events) {
        if (event.sessionID && event.type.startsWith("session.prompt.")) {
          this.promptSnapshotGeneration.set(event.sessionID, (this.promptSnapshotGeneration.get(event.sessionID) || 0) + 1);
        }
        if ((event.type.startsWith("session.permission.") || event.type.startsWith("session.question.")) &&
          (event.data?.id || event.data?.requestID)) {
          const key = `${event.type.split(".")[1]}:${event.data.id || event.data.requestID}`;
          for (const read of this.humanInputReads) {
            if (read.sessionID === event.sessionID) read.events.set(key, event);
          }
        }
        const priorInstance = next.connection.serverInstanceID;
        next = reducePublicEvent(next, event);
        applied.push({ event, priorInstance });
      }
      if (reconcileSnapshots) {
        for (const id of new Set(events.map((event) => event.sessionID).filter(Boolean))) next = reconcileMessageSnapshot(next, id);
      }
      return next;
    });
    for (const item of applied) this.reconcileAppliedEvent(item.event, item.priorInstance);
  }

  drainBufferedEvents() {
    const events = this.eventBuffer;
    this.eventBuffer = [];
    if (events.length) this.applyEvents(events, { reconcileSnapshots: true });
  }

  reconcileAppliedEvent(event, priorInstance) {
    if (event.type === "server.connected") {
      const instance = event.data?.serverInstanceID || null;
      if (priorInstance && instance && priorInstance !== instance) {
        this.retireLifecycle();
        this.requestResync(true);
      } else if (this.deferredResync) {
        this.startPendingBroadResync();
      } else if (priorInstance && event.data?.replayed === true && !this.bootstrapping && !this.resyncing && !this.resyncInterrupted) {
        store.setState((state) => ({ ...state, connection: { ...state.connection, current: true, status: "connected", error: null } }));
      } else if (!store.getState().connection.current && !this.bootstrapping) {
        this.requestResync(false);
      }
      return;
    }
    if (event.type === "server.resyncRequired") {
      this.retireLifecycle();
      this.requestResync(true);
      return;
    }
    this.scheduleEventRefresh(event);
    this.persistDone();
  }

  requestResync(broad, { silent = false } = {}) {
    if (globalThis.document?.visibilityState === "hidden") {
      const pending = this.deferredResync;
      this.deferredResync = { broad: Boolean(broad || pending?.broad), silent: silent && (pending?.silent ?? true) };
      if (!silent) store.setState((state) => ({ ...state, connection: { ...state.connection, current: false, status: "resyncing" } }));
      return;
    }
    if (this.bootstrapping || this.resyncing) {
      if (broad || (this.resyncing && !silent)) {
        this.broadResyncSilent = this.broadResyncPending ? this.broadResyncSilent && silent : silent;
        this.broadResyncPending = true;
      }
      return;
    }
    void this.resync(broad, { silent });
  }

  startPendingBroadResync() {
    if (this.bootstrapping || this.resyncing || globalThis.document?.visibilityState === "hidden") return;
    if (this.deferredResync) {
      const pending = this.deferredResync;
      this.deferredResync = null;
      this.requestResync(pending.broad, pending);
      return;
    }
    if (!this.broadResyncPending) return;
    const silent = this.broadResyncSilent;
    this.broadResyncPending = false;
    this.broadResyncSilent = true;
    void this.resync(true, { silent });
  }

  scheduleEventRefresh(event) {
    this.delegation.onEvent(event);
    const id = event.sessionID;
    if (!id) return;
    // Read before this event, so it may already be out of date.
    this.prefetch.drop(id);
    if (event.type === "session.workspace.relocated") {
      this.workspace.relocated(event, SUMMARY_REFRESH_MS);
    }
    if (["session.created", "session.updated"].includes(event.type)) {
      this.schedule(`summary:${id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(id));
      this.schedule("lists", SUMMARY_REFRESH_MS, () => this.refreshSessionLists());
    }
    if (event.type === "session.context.updated") {
      this.schedule(`summary:${id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(id));
    }
    if (event.type === "session.notice" && event.data?.message && store.getState().ui.selectedSessionID === id) {
      this.notice(event.data.message);
    }
    if (event.type.startsWith("session.prompt.") || ["session.queue.updated", "session.queue.held", "session.input.changed"].includes(event.type)) {
      this.schedule(`queue:${id}`, SUMMARY_REFRESH_MS, () => this.refreshQueue(id));
      this.schedule(`summary:${id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(id));
    }
    if ((event.type === "session.prompt.settled" || event.type === "session.interrupted" || event.type === "session.runtime.failed" ||
      (event.type === "session.active.changed" && ["idle", "error"].includes(event.data?.state))) &&
      Object.keys(store.getState().sessionData[id]?.pendingSubmissions || {}).length) {
      this.schedule(`pending-submissions:${id}`, SUMMARY_REFRESH_MS, () => this.recoverPendingSubmissions(id));
    }
    if (event.type === "session.message.updated" && event.durable) {
      this.schedule(`summary:${id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(id));
    }
    if (event.type === "session.active.changed" && event.data?.state === "running") {
      if (!this.streamIsHealthy() && store.getState().ui.selectedSessionID === id) {
        this.schedule(`live-tools:${id}`, 100, () => this.refreshLiveToolCalls(id));
      }
      this.scheduleLiveReconcile(id);
    }
    if (event.data?.call && event.type.startsWith("session.tool.")) {
      this.inspectorState.toolActivity.onEvent?.(event);
    } else if (event.type === "session.tool.started" || event.type === "session.tool.ended") {
      if (!event.data?.tool_call_id && !event.data?.toolCallID && store.getState().ui.selectedSessionID === id) {
        this.schedule(`live-tools:${id}`, 80, () => this.refreshLiveToolCalls(id));
      }
      if (store.getState().ui.selectedSessionID === id && store.getState().ui.inspector?.mode === "tool") {
        const selectionVersion = this.inspectorState.selectionVersion;
        this.schedule(`tool-inspector:${id}`, 100, async () => {
          const lifecycleEpoch = this.lifecycleEpoch;
          if (!this.inspectorState.ownsSelection(id, "tool", selectionVersion)) return;
          await this.listToolCalls(id);
          if (!this.ownsLifecycle(lifecycleEpoch) || !this.inspectorState.ownsSelection(id, "tool", selectionVersion)) return;
          const inspector = store.getState().ui.inspector;
          const callID = inspector?.mode === "tool" ? inspector.callID : null;
          const eventCallID = event.data?.tool_call_id || event.data?.toolCallID;
          if (callID && (!eventCallID || callID === eventCallID)) await this.loadToolCall(id, callID);
        });
      }
    }
    if (eventInvalidatesMessages(event) && !(event.data?.call && event.type === "session.tool.ended")) {
      this.scheduleMessageRefresh(id, event.type === "session.message.updated" ? 0 : MESSAGE_REFRESH_MS);
    }
    if (event.type === "session.runtime.failed") {
      this.schedule(`summary:${id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(id));
    }
    if (event.type === "session.active.changed" && (event.data?.lastError || event.data?.state === "error")) {
      this.schedule(`summary:${id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(id));
    }
    if (event.type === "session.tree.updated") {
      this.schedule(`tree:${id}`, SUMMARY_REFRESH_MS, () => this.refreshTree(id));
    }
    if ((event.type.startsWith("session.permission.") || event.type.startsWith("session.question.")) &&
      !(event.data?.id || event.data?.requestID)) {
      this.schedule(`human:${id}`, 80, () => this.refreshHumanInput(id));
    }
    if (event.type === "session.process.updated") {
      this.inspectorState.processes.onEvent(event);
      const state = store.getState();
      const processID = state.ui.selectedSessionID === id && state.ui.inspector?.mode === "process"
        ? state.sessionData[id]?.processDetail?.processID : null;
      if (processID) {
        const selectionVersion = this.inspectorState.selectionVersion;
        this.throttle(`process-detail:${id}`, 100, async () => {
          if (!this.inspectorState.ownsSelection(id, "process", selectionVersion)) return;
          if (store.getState().sessionData[id]?.processDetail?.processID !== processID) return;
          await Promise.all([this.refreshProcessOutput(processID), this.refreshProcess(processID)]);
        });
      }
      if (state.ui.selectedSessionID === id && state.ui.inspector?.mode === "process") {
        this.throttle(`process-list:${id}`, 750, () => this.refreshProcesses(id));
      }
    }
    if (event.type === "session.selection.changed") {
      this.schedule(`summary:${id}`, 120, () => this.refreshSessionSummary(id));
    }
    if (event.type === "session.skill.activated") {
      this.schedule(`skills:${id}`, 120, () => this.refreshSkills(id));
    }
    if (event.type === "session.tool.config.changed") {
      this.schedule(`tools:${id}`, 120, () => this.refreshTools(id));
    }
    if (event.type === "session.mcp.updated") {
      this.schedule(`mcp:${id}`, 120, () => this.refreshMcp(id));
    }
  }

  schedule(key, delay, task) {
    this.lifecycle.scheduler.schedule(key, delay, task);
  }

  throttle(key, delay, task) {
    this.lifecycle.scheduler.throttle(key, delay, task);
  }

  scheduleMessageRefresh(sessionID, delay) {
    this.hiddenMessageChanges.set(sessionID, {});
    if (store.getState().ui.selectedSessionID !== sessionID || globalThis.document?.visibilityState === "hidden") {
      return;
    }
    this.schedule(`messages:${sessionID}`, delay, () => {
      if (globalThis.document?.visibilityState === "hidden") return;
      if (store.getState().ui.selectedSessionID !== sessionID) return;
      if (!this.hiddenMessageChanges.has(sessionID)) return;
      return this.refreshMessages(sessionID, { tail: true });
    });
  }

  scheduleLiveReconcile(sessionID) {
    if (this.streamIsHealthy()) return;
    if (globalThis.document?.visibilityState === "hidden") return;
    if (store.getState().ui.selectedSessionID !== sessionID) return;
    const key = `live-reconcile:${sessionID}`;
    if (this.refreshTimers.has(key) || this.liveReconcileRunning.has(sessionID)) return;
    const lifecycleEpoch = this.lifecycleEpoch;
    this.schedule(key, LIVE_RECONCILE_MS, async () => {
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      if (this.streamIsHealthy()) return;
      if (globalThis.document?.visibilityState === "hidden") return;
      if (store.getState().ui.selectedSessionID !== sessionID) return;
      if (store.getState().active[sessionID]?.state !== "running") return;
      this.liveReconcileRunning.add(sessionID);
      try {
        await this.refreshLiveToolCalls(sessionID);
        if (this.lifecycleEpoch !== lifecycleEpoch) return;
        if (store.getState().ui.selectedSessionID !== sessionID) return;
        const lastRecovery = this.lastMessageRecovery.get(sessionID) || 0;
        if (Date.now() - lastRecovery >= MESSAGE_RECOVERY_MS) {
          this.lastMessageRecovery.set(sessionID, Date.now());
          await this.refreshMessages(sessionID, { tail: true });
        }
      } finally {
        if (this.lifecycleEpoch === lifecycleEpoch) {
          this.liveReconcileRunning.delete(sessionID);
          this.scheduleLiveReconcile(sessionID);
        }
      }
    });
  }

  streamIsHealthy() {
    const connection = store.getState().connection;
    return connection.streamHealthy === true && connection.deltaUpdates === true;
  }

  onVisibilityChange() {
    if (globalThis.document?.visibilityState === "hidden") return;
    this.startPendingBroadResync();
    const id = store.getState().ui.selectedSessionID;
    if (!id) return;
    if (this.hiddenMessageChanges.has(id)) this.scheduleMessageRefresh(id, MESSAGE_REFRESH_MS);
    if (store.getState().active[id]?.state === "running") {
      this.schedule(`live-tools:${id}`, 100, () => this.refreshLiveToolCalls(id));
    }
  }

  async resync(broad = false, { silent = false } = {}) {
    if (globalThis.document?.visibilityState === "hidden") {
      this.requestResync(broad, { silent });
      return;
    }
    if (this.resyncing || this.bootstrapping) {
      this.requestResync(broad, { silent });
      return;
    }
    const lifecycleEpoch = this.lifecycleEpoch;
    const disconnectSerial = this.resyncDisconnectSerial;
    const awaitingStream = this.resyncAwaitingStream;
    this.resyncing = true;
    this.resyncEpoch = lifecycleEpoch;
    this.bufferEvents = true;
    this.eventBuffer = [];
    let selected = null;
    let selectedVersion = null;
    if (!silent) store.setState((state) => ({
      ...state,
      connection: { ...state.connection, current: false, status: "resyncing" },
    }));
    try {
      const previouslyActive = Object.keys(store.getState().active);
      const [active] = await Promise.all([api.activeSessions(), this.refreshSessionLists()]);
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      store.setState((state) => installActiveSnapshot(state, active.data));
      const relevant = new Set([
        ...Object.keys(store.getState().sessionData),
        ...previouslyActive,
        ...Object.keys(active.data),
      ]);
      selected = store.getState().ui.selectedSessionID;
      selectedVersion = this.inspectorState.selectionVersion;
      if (selected) relevant.add(selected);
      if (selected) await Promise.all([
        this.refreshSessionSummary(selected),
        this.loadSession(selected, { force: true, preserveHistory: true }),
      ]);
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      if (selected && store.getState().ui.inspector?.mode === "tool") {
        const selection = this.inspectorState.selectionVersion;
        await this.listToolCalls(selected);
        if (!this.ownsLifecycle(lifecycleEpoch)) return;
        if (this.inspectorState.ownsSelection(selected, "tool", selection)) {
          const callID = store.getState().ui.inspector?.callID;
          if (callID) await this.inspectorState.toolActivity.load(selected, callID, { force: true });
        }
        if (!this.ownsLifecycle(lifecycleEpoch)) return;
      }
      for (const id of relevant) {
        if (id === selected) continue;
        await this.catchUpHistory(id);
        if (this.lifecycleEpoch !== lifecycleEpoch) return;
      }
      await this.refreshProcessLocalState();
      if (selected && store.getState().ui.selectedSessionID === selected && store.getState().ui.inspector?.mode === "process") {
        const processID = store.getState().ui.inspector.processID || store.getState().sessionData[selected]?.processDetail?.processID;
        const selection = this.inspectorState.selectionVersion;
        if (processID) {
          await this.refreshProcess(processID);
          if (this.ownsLifecycle(lifecycleEpoch) && this.inspectorState.ownsSelection(selected, "process", selection) &&
              (store.getState().ui.inspector.processID || store.getState().sessionData[selected]?.processDetail?.processID) === processID) {
            await this.refreshProcessOutput(processID);
          }
        }
      }
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      await this.delegation.loadVisible({ force: true });
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      if (broad) {
        for (const id of relevant) {
          await Promise.allSettled([
            this.refreshQueue(id),
            this.refreshTree(id),
            this.refreshProcesses(id),
          ]);
          if (this.lifecycleEpoch !== lifecycleEpoch) return;
        }
      }
      this.drainBufferedEvents();
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      // A snapshot interrupted by a stream failure cannot establish a current state,
      // even if a reconnect completed before the snapshot reads finished.
      if (awaitingStream || this.resyncDisconnectSerial !== disconnectSerial || this.resyncAwaitingStream) return;
      this.resyncInterrupted = false;
      store.setState((state) => ({
        ...state,
        connection: { ...state.connection, current: true, status: "connected", error: null },
      }));
      this.persistDone();
    } catch (error) {
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      this.drainBufferedEvents();
      if (this.lifecycleEpoch !== lifecycleEpoch) return;
      // Navigation cancels reads for the old session without losing the stream.
      if (error?.name === "AbortError" && selected && this.inspectorState.selectionVersion !== selectedVersion) {
        this.requestResync(true, { silent });
        return;
      }
      this.fail(error);
    } finally {
      if (this.resyncEpoch === lifecycleEpoch) {
        this.bufferEvents = false;
        this.eventBuffer = [];
        this.resyncing = false;
        this.resyncEpoch = null;
        this.startPendingBroadResync();
      }
    }
  }

  async catchUpHistory(sessionID, { after: startingSeq, recovery = null } = {}) {
    const lifecycleEpoch = this.lifecycleEpoch;
    if (!recovery) {
      if (this.historyRecoveries.get(sessionID)?.epoch === lifecycleEpoch) return;
      recovery = { epoch: lifecycleEpoch, background: false };
      this.historyRecoveries.set(sessionID, recovery);
    }
    const owns = () => this.lifecycleEpoch === lifecycleEpoch && this.historyRecoveries.get(sessionID) === recovery;
    if (!owns()) return;
    const after = startingSeq ?? store.getState().sessionData[sessionID]?.latestSeq ?? 0;
    let response;
    try { response = await api.history(sessionID, after, 200); }
    catch (error) {
      if (owns()) this.historyRecoveries.delete(sessionID);
      if (error instanceof ApiError && error.status === 404) return;
      throw error;
    }
    if (!owns()) return;
    this.applyEvents(response.data, { reconcileSnapshots: true });
    if (!response.hasMore) {
      this.historyRecoveries.delete(sessionID);
      if (recovery.background) {
        // Live events can arrive between replay pages. Restore current snapshots
        // after the backlog drains rather than leaving an older replay state.
        this.schedule(`history-reconcile:${sessionID}`, 0, () => {
          if (this.lifecycleEpoch === lifecycleEpoch) this.requestResync(false, { silent: true });
        });
      }
      return;
    }
    const next = response.data.at(-1)?.durable?.seq || after;
    if (next <= after) {
      this.historyRecoveries.delete(sessionID);
      throw new Error("Event history did not advance.");
    }
    // Yield between bounded reads so a large event backlog cannot block chat paint.
    recovery.background = true;
    this.schedule(`history:${sessionID}`, 0, () => this.catchUpHistory(sessionID, { after: next, recovery }));
  }

  captureTitleSnapshot() {
    const generations = new Map(this.titleMutationGeneration);
    // Metadata reads that predate an explicit title change cannot undo it.
    return (summary) => {
      const current = store.getState().sessions[summary.id];
      if (!current || (generations.get(summary.id) || 0) === (this.titleMutationGeneration.get(summary.id) || 0)) return summary;
      this.schedule(`summary:${summary.id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(summary.id));
      return { ...summary, title: current.title };
    };
  }

  async refreshSessionLists({ preserveLoaded = true } = {}) {
    const ownsWorkspace = this.workspace.guard();
    const lifecycleEpoch = this.lifecycleEpoch;
    const preserveTitle = this.captureTitleSnapshot();
    let [current, archived] = await Promise.all([
      api.listSessions({ archived: false, limit: 100, order: "lastUserDesc" }),
      api.listSessions({ archived: true, limit: 30, order: "lastUserDesc" }),
    ]);
    if (this.lifecycleEpoch !== lifecycleEpoch || !ownsWorkspace()) return;
    current = { ...current, data: current.data.map(preserveTitle) };
    archived = { ...archived, data: archived.data.map(preserveTitle) };
    for (const session of [...current.data, ...archived.data]) this.workspace.observe(session.id, session);
    store.setState((state) => {
      let next = installSessionLists(
        state,
        current,
        archived,
        this.queueServerRevisions,
        { preserveLoaded },
      );
      for (const [sessionID, mutations] of this.sessionPendingMutations) {
        if (!mutations.length) continue;
        const base = next.sessions[sessionID] || state.sessions[sessionID];
        if (!base) continue;
        let visible = base;
        for (const mutation of mutations) visible = optimisticSessionPatch(visible, mutation.patch);
        next = installSessionSummary(next, visible);
      }
      for (const [sessionID, selection] of this.pendingSelections) {
        const session = next.sessions[sessionID];
        if (!session) continue;
        next = {
          ...next,
          sessions: {
            ...next.sessions,
            [sessionID]: { ...session, selection },
          },
        };
      }
      return next;
    });
    void this.resolveVisibleLocations();
    void this.delegation.loadVisible();
  }

  async loadMoreSessions(archived = false) {
    const ownsWorkspace = this.workspace.guard();
    const preserveTitle = this.captureTitleSnapshot();
    const state = store.getState();
    const cursor = archived ? state.archivedCursor : state.sessionsCursor;
    if (!cursor) return;
    const lifecycleEpoch = this.lifecycleEpoch;
    const response = await api.listSessions({
      archived,
      limit: archived ? 30 : 100,
      order: "lastUserDesc",
      cursor,
    });
    if (!this.ownsLifecycle(lifecycleEpoch) || !ownsWorkspace()) return;
    // A newer list snapshot owns pagination once its cursor changes.
    if ((archived ? store.getState().archivedCursor : store.getState().sessionsCursor) !== cursor) return;
    const incoming = response.data.map(preserveTitle);
    for (const session of incoming) this.workspace.observe(session.id, session);
    store.setState((current) => {
      const sessions = { ...current.sessions };
      for (const item of incoming) {
        sessions[item.id] = mergeServerSessionSummary(
          sessions[item.id],
          item,
          this.queueServerRevisions,
        );
      }
      const key = archived ? "archivedOrder" : "sessionOrder";
      return {
        ...current,
        sessions,
        [key]: [...new Set([...current[key], ...incoming.map((item) => item.id)])],
        ...(archived && Number.isFinite(response.total) ? { archivedTotal: response.total } : {}),
        [archived ? "archivedCursor" : "sessionsCursor"]: response.cursor?.next || null,
      };
    });
    void this.resolveVisibleLocations();
    void this.delegation.loadVisible();
  }

  async countSessions({ directory = null, archived = false } = {}) {
    const response = await api.listSessions({
      directory: directory || undefined,
      archived,
      limit: 1,
      order: "lastUserDesc",
    });
    return Number.isFinite(response.total) ? response.total : response.data.length;
  }

  /** Reads a session that is likely to open next. */
  prefetchSession(sessionID) {
    const state = store.getState();
    if (!sessionID || !state.connection.current || state.ui.selectedSessionID === sessionID) return;
    const data = state.sessionData[sessionID];
    if (data?.loading || data?.messageSnapshotLoaded) return;
    this.prefetch.start(sessionID, () => api.messages(sessionID, { limit: INITIAL_MESSAGE_LIMIT, order: "desc" }, { priority: "low" }));
  }

  async refreshSessionSummary(sessionID) {
    const ownsWorkspace = this.workspace.guard();
    const lifecycleEpoch = this.lifecycleEpoch;
    const preserveTitle = this.captureTitleSnapshot();
    const response = await api.getSession(sessionID, { priority: "low" });
    if (this.lifecycleEpoch !== lifecycleEpoch || !ownsWorkspace()) return;
    const incoming = preserveTitle(response.data);
    this.workspace.observe(sessionID, incoming);
    store.setState((state) => {
      let summary = incoming;
      const localLastUserMessage = state.sessions[sessionID]?.time?.lastUserMessage || null;
      const serverLastUserMessage = summary.time?.lastUserMessage || null;
      const localLastUserTime = Date.parse(localLastUserMessage || "");
      const serverLastUserTime = Date.parse(serverLastUserMessage || "");
      if (
        localLastUserMessage && Number.isFinite(localLastUserTime) &&
        (!Number.isFinite(serverLastUserTime) || localLastUserTime > serverLastUserTime)
      ) {
        summary = {
          ...summary,
          time: { ...summary.time, lastUserMessage: localLastUserMessage },
        };
      }
      for (const mutation of this.sessionPendingMutations.get(sessionID) || []) {
        summary = optimisticSessionPatch(summary, mutation.patch);
      }
      const selection = this.pendingSelections.get(sessionID);
      if (selection) summary = { ...summary, selection };
      summary = mergeServerSessionSummary(
        state.sessions[sessionID],
        summary,
        this.queueServerRevisions,
      );
      return mergeSessionSummary(state, summary);
    });
  }

  async resolveVisibleLocations() {
    const ownsWorkspace = this.workspace.guard();
    const lifecycleEpoch = this.lifecycleEpoch;
    const state = store.getState();
    const groups = sidebarSessionGroups(state);
    const ids = groups.search ?? [...groups.pinned, ...groups.inbox,
      ...(state.ui.sidebarSettledOpen ? groups.archived : [])];
    const directories = [...new Set(
      [...ids, state.ui.selectedSessionID]
        .map((id) => state.sessions[id]?.location?.directory)
        .filter(Boolean),
    )].filter((directory) => !state.locations[directory]);
    await Promise.all(directories.map((directory) => this.locationReads.run(
      `${lifecycleEpoch}:${this.workspace.epoch}:${directory}`, async () => {
        if (!this.ownsLifecycle(lifecycleEpoch) || !ownsWorkspace()) return;
        if (store.getState().locations[directory]) return;
        try {
          const response = await api.resolveLocation(directory);
          if (!this.ownsLifecycle(lifecycleEpoch) || !ownsWorkspace()) return;
          store.setState((current) => ({
            ...current,
            locations: { ...current.locations, [directory]: response.data },
          }));
        } catch {
          if (!this.ownsLifecycle(lifecycleEpoch) || !ownsWorkspace()) return;
          store.setState((current) => ({
            ...current,
            locations: {
              ...current.locations,
              [directory]: { directory, name: directory.split("/").filter(Boolean).at(-1) || directory, git: null },
            },
          }));
        }
      },
    )));
  }

  async searchSessions(query) {
    const generation = ++this.searchGeneration;
    const ownsWorkspace = this.workspace.guard();
    const lifecycleEpoch = this.lifecycleEpoch;
    const preserveTitle = this.captureTitleSnapshot();
    const value = query.trim();
    store.setState((state) => ({ ...state, ui: { ...state.ui, search: query, searching: Boolean(value) } }));
    if (!value) {
      store.setState((state) => ({ ...state, ui: { ...state.ui, searchResults: [], searching: false } }));
      return;
    }
    let response;
    try {
      response = await api.listSessions({ search: value, limit: 100, order: "lastUserDesc" });
    } catch (error) {
      if (
        this.ownsLifecycle(lifecycleEpoch)
        && generation === this.searchGeneration
        && store.getState().ui.search === query
      ) {
        store.setState((state) => ({ ...state, ui: { ...state.ui, searching: false } }));
      }
      throw error;
    }
    if (!this.ownsLifecycle(lifecycleEpoch) || generation !== this.searchGeneration) return;
    if (!ownsWorkspace()) {
      // A relocation or typed workspace failure retired the binding snapshot
      // used by this request. Retry the still-current query instead of leaving
      // the sidebar in a permanent loading state.
      if (store.getState().ui.search === query) {
        void this.searchSessions(query).catch(() => {});
      }
      return;
    }
    const incoming = response.data.map(preserveTitle);
    for (const session of incoming) this.workspace.observe(session.id, session);
    if (!this.ownsLifecycle(lifecycleEpoch) || generation !== this.searchGeneration) return;
    if (!ownsWorkspace()) {
      if (store.getState().ui.search === query) {
        void this.searchSessions(query).catch(() => {});
      }
      return;
    }
    store.setState((state) => {
      const sessions = { ...state.sessions };
      for (const item of incoming) {
        sessions[item.id] = mergeServerSessionSummary(
          sessions[item.id],
          item,
          this.queueServerRevisions,
        );
      }
      return {
        ...state,
        sessions,
        ui: { ...state.ui, searchResults: response.data.map((item) => item.id), searching: false },
      };
    });
    void this.resolveVisibleLocations();
  }

  async applyRoute() {
    const route = currentRoute();
    if (route.name === "session") {
      this.selectSession(route.sessionID, { navigate: false });
      await this.loadSession(route.sessionID);
      return;
    }
    if (route.name === "new") {
      const id = route.draftID || this.createDraft({ navigate: false });
      if (!route.draftID) navigate(draftPath(id), { replace: true });
      store.setState((state) => ({
        ...state,
        ui: { ...state.ui, selectedSessionID: null, newSession: true, sidebarOpen: window.innerWidth > 760 },
      }));
      return;
    }
    if (route.name === "home") {
      const first = store.getState().sessionOrder[0];
      if (first) {
        history.replaceState({}, "", sessionPath(first));
        this.selectSession(first, { navigate: false });
        await this.loadSession(first);
      } else {
        const id = this.createDraft({ navigate: false });
        history.replaceState({}, "", draftPath(id));
        store.setState((state) => ({
          ...state,
          ui: {
            ...state.ui,
            selectedSessionID: null,
            newSession: true,
            sidebarOpen: window.innerWidth > 760,
          },
        }));
      }
    }
  }

  selectSession(sessionID, { navigate: shouldNavigate = true } = {}) {
    this.clearNotice();
    const previousID = store.getState().ui.selectedSessionID;
    if (previousID !== sessionID) {
      if (previousID) {
        this.visibleMessageAnchors.delete(previousID);
        const root = `/api/v1/session/${encodeURIComponent(previousID)}`;
        api.reads.cancel((path) => path === root || path.startsWith(`${root}?`) || path.startsWith(`${root}/`));
        this.messageRefreshGeneration.set(previousID, (this.messageRefreshGeneration.get(previousID) || 0) + 1);
        if (store.getState().sessionData[previousID]?.loading) this.setSessionField(previousID, "loading", false);
        if (store.getState().sessionData[previousID]?.loadingOlder) this.setSessionField(previousID, "loadingOlder", false);
      }
      this.inspectorState.invalidateSelection();
    }
    const done = { ...store.getState().ui.doneUnreviewed, [sessionID]: false };
    const reviewed = readReviewed();
    reviewed[sessionID] = new Date().toISOString();
    writeReviewed(reviewed);
    writeDone(done);
    store.setState((state) => ({
      ...state,
      sessions: previousID !== sessionID && state.sessions[sessionID]
        ? { ...state.sessions, [sessionID]: { ...state.sessions[sessionID], coldCompaction: null } }
        : state.sessions,
      ui: {
        ...state.ui,
        selectedSessionID: sessionID,
        inspector: previousID === sessionID ? state.ui.inspector : null,
        newSession: false,
        sidebarOpen: window.innerWidth > 760 ? state.ui.sidebarOpen : false,
        doneUnreviewed: done,
      },
    }));
    this.schedule(`summary:${sessionID}`, 0, () => this.refreshSessionSummary(sessionID));
    if (previousID !== sessionID && store.getState().active[sessionID]?.state === "running") {
      this.schedule(`live-tools:${sessionID}`, 100, () => this.refreshLiveToolCalls(sessionID));
    }
    if (store.getState().active[sessionID]?.state === "running") this.scheduleLiveReconcile(sessionID);
    if (shouldNavigate) navigate(sessionPath(sessionID));
  }

  markSessionUnread(sessionID) {
    const done = { ...store.getState().ui.doneUnreviewed, [sessionID]: true };
    writeDone(done);
    store.setState((state) => ({
      ...state,
      ui: { ...state.ui, doneUnreviewed: done },
    }));
  }

  async loadSession(sessionID, { force = false, preserveHistory = false } = {}) {
    const ownsWorkspace = this.workspace.guard();
    const preserveTitle = this.captureTitleSnapshot();
    const lifecycleEpoch = this.lifecycleEpoch;
    const existing = store.getState().sessionData[sessionID];
    if (existing?.loading) return;
    if (existing?.loaded && existing?.messageSnapshotLoaded && (!force || preserveHistory)) {
      void this.delegation.refresh(sessionID);
      const changedWhileHidden = this.hiddenMessageChanges.has(sessionID);
      await Promise.all([
        this.refreshQueue(sessionID), this.refreshHumanInput(sessionID),
        force || changedWhileHidden ? this.refreshMessages(sessionID, { tail: true }) : Promise.resolve(),
      ]);
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
      if (force) await this.catchUpHistory(sessionID, { after: existing.latestSeq || 0 });
      void this.recoverPendingSubmissions(sessionID);
      return;
    }
    if (existing?.loaded) this.hiddenMessageChanges.set(sessionID, {});
    const snapshotChange = this.hiddenMessageChanges.get(sessionID);
    const loadGeneration = (this.messageRefreshGeneration.get(sessionID) || 0) + 1;
    this.messageRefreshGeneration.set(sessionID, loadGeneration);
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
      const queueGeneration = this.queueMutationGeneration.get(sessionID) || 0;
      const [session, messages] = await Promise.all([sessionPromise, messagesPromise]);
      if (this.lifecycleEpoch !== lifecycleEpoch || this.messageRefreshGeneration.get(sessionID) !== loadGeneration) return;
      store.setState((state) => {
        const current = state.sessionData[sessionID] || {};
        const loadedMessages = [...messages.data].reverse();
        const live = discardRemovedBranchAnchors(current, loadedMessages, { complete: !messages.cursor?.next });
        const activeTurnID = state.active[sessionID]?.turnID ?? null;
        const mergedSession = mergeServerSessionSummary(
          state.sessions[sessionID],
          preserveTitle(cachedSession || !ownsWorkspace() ? state.sessions[sessionID] || session.data : session.data),
          this.queueServerRevisions,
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
      if (this.hiddenMessageChanges.get(sessionID) === snapshotChange) {
        this.hiddenMessageChanges.delete(sessionID);
      }
      void this.delegation.refresh(sessionID);
      const promptGeneration = this.promptSnapshotGeneration.get(sessionID) || 0;
      void api.queue(sessionID, { view: store.getState().ui.selectedSessionID === sessionID ? "browser" : undefined }).then((response) => {
        if (
          this.lifecycleEpoch === lifecycleEpoch &&
          this.messageRefreshGeneration.get(sessionID) === loadGeneration
        ) {
          this.installAuthoritativeQueue(sessionID, response.data, queueGeneration, promptGeneration);
        }
      }).catch(() => {});
      void this.refreshHumanInput(sessionID, {
        owns: () => this.messageRefreshGeneration.get(sessionID) === loadGeneration,
      }).catch(() => {});
      // Also brings a prefetched page up to date.
      await this.catchUpHistory(sessionID);
      void this.recoverPendingSubmissions(sessionID);
      if (this.lifecycleEpoch === lifecycleEpoch && this.hiddenMessageChanges.has(sessionID) &&
          store.getState().ui.selectedSessionID === sessionID) {
        this.scheduleMessageRefresh(sessionID, MESSAGE_REFRESH_MS);
      }
    } catch (error) {
      if (this.lifecycleEpoch !== lifecycleEpoch || this.messageRefreshGeneration.get(sessionID) !== loadGeneration) return;
      store.setState((state) => ({
        ...state,
        sessionData: { ...state.sessionData, [sessionID]: { ...state.sessionData[sessionID], loading: false, loadError: error?.name === "AbortError" ? null : errorMessage(error) } },
      }));
      if (error?.name === "AbortError") return;
      throw error;
    }
  }

  async loadOlderMessages(sessionID) {
    const data = store.getState().sessionData[sessionID];
    if (!data?.messageCursor || data.loadingOlder) return;
    const startingCursor = data.messageCursor;
    const lifecycleEpoch = this.lifecycleEpoch;
    const generation = (this.messageRefreshGeneration.get(sessionID) || 0) + 1;
    this.messageRefreshGeneration.set(sessionID, generation);
    const owns = () => this.lifecycleEpoch === lifecycleEpoch && this.messageRefreshGeneration.get(sessionID) === generation;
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
      if (this.hiddenMessageChanges.has(sessionID) && store.getState().ui.selectedSessionID === sessionID) {
        this.scheduleMessageRefresh(sessionID, MESSAGE_REFRESH_MS);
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

  setVisibleMessageAnchor(sessionID, messageID) {
    if (messageID) this.visibleMessageAnchors.set(sessionID, messageID);
    else this.visibleMessageAnchors.delete(sessionID);
  }

  async loadLatestMessages(sessionID) {
    return this.refreshMessages(sessionID, { reset: true });
  }

  async refreshMessages(sessionID, { tail = false, reset = false } = {}) {
    const sessionData = store.getState().sessionData[sessionID];
    if (!sessionData?.loaded || sessionData.loading) return;
    if (sessionData.loadingOlder && !reset) {
      this.hiddenMessageChanges.set(sessionID, {});
      return;
    }
    const browsingHistory = sessionData.hasNewerMessages && !reset;
    // A later event or read replaces this marker, so an older snapshot cannot clear it.
    const refreshChange = {};
    this.hiddenMessageChanges.set(sessionID, refreshChange);
    const generation = (this.messageRefreshGeneration.get(sessionID) || 0) + 1;
    const lifecycleEpoch = this.lifecycleEpoch;
    this.messageRefreshGeneration.set(sessionID, generation);
    if (sessionData.loadingOlder) this.setSessionField(sessionID, "loadingOlder", false);
    let response = await api.messages(sessionID, { limit: reset ? INITIAL_MESSAGE_LIMIT : tail || browsingHistory ? MESSAGE_TAIL_LIMIT : 100, order: "desc" }, {
      priority: store.getState().ui.selectedSessionID === sessionID ? "high" : "low",
    });
    if (
      this.lifecycleEpoch !== lifecycleEpoch ||
      this.messageRefreshGeneration.get(sessionID) !== generation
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
      if (this.hiddenMessageChanges.get(sessionID) === refreshChange) this.hiddenMessageChanges.delete(sessionID);
      return;
    }
    if (!reset) {
      response = await completeMessageWindow({
        response,
        messages: sessionData.messages || [],
        fetchPage: (cursor) => api.messages(sessionID, { limit: 100, order: "desc", cursor }),
        fetchLatest: () => api.messages(sessionID, { limit: MESSAGE_TAIL_LIMIT, order: "desc" }),
        owns: () => this.lifecycleEpoch === lifecycleEpoch && this.messageRefreshGeneration.get(sessionID) === generation,
      });
      if (!response || this.lifecycleEpoch !== lifecycleEpoch || this.messageRefreshGeneration.get(sessionID) !== generation) return;
    }
    const latest = [...response.data].reverse();
    const anchor = this.visibleMessageAnchors.get(sessionID);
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
        anchor: reset ? null : this.visibleMessageAnchors.get(sessionID),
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
    if (this.hiddenMessageChanges.get(sessionID) === refreshChange) {
      this.hiddenMessageChanges.delete(sessionID);
    }
  }

  async refreshLiveToolCalls(sessionID) {
    const runtime = store.getState().active[sessionID];
    if (!runtime?.turnID) return;
    const turnID = runtime.turnID;
    const observedRevisions = new Map(Object.entries(store.getState().sessionData[sessionID]?.liveTools || {})
      .map(([id, call]) => [id, call.callRevision || 0]));
    const generation = (this.liveToolRefreshGeneration.get(sessionID) || 0) + 1;
    const lifecycleEpoch = this.lifecycleEpoch;
    this.liveToolRefreshGeneration.set(sessionID, generation);
    const owns = () => this.lifecycleEpoch === lifecycleEpoch &&
      this.liveToolRefreshGeneration.get(sessionID) === generation &&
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

  async refreshQueue(sessionID) {
    if (!store.getState().sessionData[sessionID]?.loaded) return;
    const generation = this.queueMutationGeneration.get(sessionID) || 0;
    const lifecycleEpoch = this.lifecycleEpoch;
    const promptGeneration = this.promptSnapshotGeneration.get(sessionID) || 0;
    const response = await api.queue(sessionID, { view: store.getState().ui.selectedSessionID === sessionID ? "browser" : undefined });
    if (this.lifecycleEpoch !== lifecycleEpoch) return;
    this.installAuthoritativeQueue(sessionID, response.data, generation, promptGeneration);
  }

  async refreshHumanInput(sessionID, { owns = () => true } = {}) {
    const generation = this.humanInputGeneration.get(sessionID) || 0;
    const lifecycleEpoch = this.lifecycleEpoch;
    const read = { sessionID, events: new Map() };
    this.humanInputReads.add(read);
    try {
      const [permissions, questions] = await Promise.all([api.permissions(sessionID), api.questions(sessionID)]);
      if (this.lifecycleEpoch !== lifecycleEpoch || !owns()) return;
      if ((this.humanInputGeneration.get(sessionID) || 0) !== generation) return;
      this.installHumanInput(sessionID, permissions.data, questions.data, [...read.events.values()]);
    } finally {
      this.humanInputReads.delete(read);
    }
  }

  async refreshProcessLocalState() {
    const lifecycleEpoch = this.lifecycleEpoch;
    const state = store.getState();
    const attentionIDs = Object.entries(state.attention)
      .filter(([, value]) => (value?.permissions || 0) + (value?.questions || 0) > 0)
      .map(([id]) => id);
    const inspectedIDs = Object.entries(state.sessionData)
      .filter(([, value]) => value?.permissions || value?.questions || value?.processes)
      .map(([id]) => id);
    const ids = new Set([
      ...Object.keys(state.active),
      ...attentionIDs,
      ...inspectedIDs,
      state.ui.selectedSessionID,
    ].filter(Boolean));
    for (const id of ids) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
      if (state.active[id]?.state === "running") this.scheduleLiveReconcile(id);
      await Promise.allSettled([
        this.refreshHumanInput(id),
        this.refreshProcesses(id),
        this.refreshLiveToolCalls(id),
      ]);
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
    }
  }

  async refreshTree(sessionID) {
    return this.inspectorState.refreshTree(sessionID);
  }

  async loadMoreTree(sessionID) {
    return this.inspectorState.loadMoreTree(sessionID);
  }

  async refreshProcesses(sessionID) {
    if (store.getState().ui.inspector?.mode !== "process" && !store.getState().sessionData[sessionID]?.processes) return;
    const request = this.inspectorState.nextRequest(sessionID, "process:list");
    const selection = this.inspectorState.selectedRequest(sessionID, "process");
    const response = await api.processes({ sessionID, limit: 200 });
    if (
      !this.inspectorState.ownsRequest(request) ||
      !this.inspectorState.ownsSelection(sessionID, "process", selection)
    ) return;
    this.setSessionField(sessionID, "processes", response.data);
  }

  async refreshTools(sessionID) {
    return this.workspace.refreshTools(sessionID);
  }

  async refreshSkills(sessionID) {
    return this.workspace.refreshSkills(sessionID);
  }

  async refreshMcp(sessionID) {
    return this.workspace.refreshMcp(sessionID);
  }

  async loadModels(directory, provider = null, search = null) {
    return this.workspace.loadModels(directory, provider, search);
  }

  async loadProviders(directory = null) {
    return this.workspace.loadProviders(directory);
  }

  setSessionField(sessionID, key, value) {
    store.setState((state) => ({
      ...state,
      sessionData: { ...state.sessionData, [sessionID]: { ...state.sessionData[sessionID], [key]: value } },
    }));
  }

  installQueue(sessionID, queue, { authoritative = true, hydrateActive = true } = {}) {
    if (authoritative) this.queueServerRevisions.set(sessionID, queue.revision || 0);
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

  installAuthoritativeQueue(sessionID, queue, requestGeneration = null, promptGeneration = null) {
    // Releasing a recovery hold does not change the queue revision. An older
    // GET or PATCH response must not restore a hold we already acknowledged.
    if (queue.recovery && this.acknowledgedRecoveryIDs.get(sessionID)?.has(queue.recovery.id)) return;
    const incomingRevision = queue.revision || 0;
    const knownRevision = this.queueServerRevisions.get(sessionID) || 0;
    if (incomingRevision < knownRevision) return;
    this.queueServerRevisions.set(sessionID, incomingRevision);
    const pending = this.queuePendingMutations.get(sessionID) || [];
    let visible = queue;
    for (const mutation of pending) visible = applyQueueOperations(visible, mutation.operations);
    if (pending.length) {
      visible = { ...visible, revision: (queue.revision || 0) + pending.length };
      this.installQueue(sessionID, visible, { authoritative: false });
      return;
    }
    if (
      requestGeneration !== null &&
      (this.queueMutationGeneration.get(sessionID) || 0) !== requestGeneration
    ) return;
    this.installQueue(sessionID, queue, { hydrateActive: promptGeneration === null ||
      (this.promptSnapshotGeneration.get(sessionID) || 0) === promptGeneration });
  }

  installHumanInput(sessionID, permissions, questions, events = []) {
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

  createDraft({ navigate: shouldNavigate = true, location = null, selection = null } = {}) {
    this.clearNotice();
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
    const lifecycleEpoch = this.lifecycleEpoch;
    const pendingExtras = this.bootstrapExtras?.epoch === lifecycleEpoch
      ? this.bootstrapExtras.pending : null;
    if ((!selection && recent) || (!recent && pendingExtras)) {
      const canceled = new Promise((resolve) => this.draftDefaultCancels.set(id, resolve));
      const automatic = (async () => {
        if (!recent) await pendingExtras;
        if (!this.ownsLifecycle(lifecycleEpoch)) return;
        let current = store.getState().drafts[id];
        // A New click can precede the deferred recent-workspace response.
        // Fill only untouched binding fields; keep the user's text and choices.
        if (!current || current.location !== draft.location) return;
        const directory = recent || store.getState().recentLocations[0]?.directory || "";
        if (!directory) return;
        if (selection) {
          if (!recent) this.updateDraft(id, { location: directory });
          return;
        }
        const providers = await this.loadProviders(directory).catch(() => []);
        if (!this.ownsLifecycle(lifecycleEpoch)) return;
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
        this.updateDraft(id, patch);
      })().catch(() => {});
      const defaults = Promise.race([automatic, canceled]).finally(() => {
        this.draftDefaultLoads.delete(id);
        this.draftDefaultCancels.delete(id);
      });
      this.draftDefaultLoads.set(id, defaults);
    }
    if (shouldNavigate) navigate(draftPath(id));
    return id;
  }

  updateDraft(id, patch) {
    const current = store.getState().drafts[id] || { id, attachments: [] };
    // An explicit workspace must not wait for optional startup scans.
    if (patch.location !== undefined && patch.location !== current.location) this.draftDefaultCancels.get(id)?.();
    const draft = { ...current, ...patch, id, updatedAt: new Date().toISOString() };
    const drafts = { ...store.getState().drafts, [id]: draft };
    store.setState((state) => ({ ...state, drafts }));
    const persistedDrafts = { ...readDrafts() };
    if ((draft.text || "").trim() || draft.attachments?.length) persistedDrafts[id] = draft;
    else delete persistedDrafts[id];
    writeDrafts(persistedDrafts);
  }

  deleteDraft(id) {
    this.draftDefaultCancels.get(id)?.();
    clearImageUploads(`draft:${id}`);
    const drafts = { ...store.getState().drafts };
    delete drafts[id];
    const persistedDrafts = { ...readDrafts() };
    delete persistedDrafts[id];
    writeDrafts(persistedDrafts);
    store.setState((state) => ({ ...state, drafts }));
  }

  async submitDraft(id, { delivery = "steer", background = false } = {}) {
    const lifecycleEpoch = this.lifecycleEpoch;
    await this.draftDefaultLoads.get(id);
    if (!this.ownsLifecycle(lifecycleEpoch)) return;
    const draft = store.getState().drafts[id];
    if (!draft) throw new Error("Draft was not found.");
    if (!(draft.text || "").trim() && !draft.attachments?.length) throw new Error("Write a prompt or attach an image first.");
    const sessionID = await this.createSessionFromDraft(id);
    if (!this.ownsLifecycle(lifecycleEpoch) || !sessionID) return;
    if (!background) this.selectSession(sessionID);
    try {
      await this.submitPrompt(sessionID, {
        text: draft.text || "",
        attachments: draft.attachments || [],
        delivery,
      });
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
      this.deleteDraft(id);
      if (background) {
        this.createDraft({
          location: draft.location || null,
          selection: {
            provider: draft.provider || "",
            model: draft.model || "",
            reasoningEffort: draft.reasoningEffort || "",
          },
        });
      }
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
      if (!background && draft.text) this.setSessionField(sessionID, "editorHandoff", draft.text);
      throw error;
    }
  }

  async createSessionFromDraft(id, { titleText = null } = {}) {
    const lifecycleEpoch = this.lifecycleEpoch;
    await this.draftDefaultLoads.get(id);
    if (!this.ownsLifecycle(lifecycleEpoch)) return null;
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
    if (!this.ownsLifecycle(lifecycleEpoch)) return null;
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
    this.queueServerRevisions.set(sessionID, response.data.queue?.revision || 0);
    // A project becomes "recent" the moment it holds a session, so the location
    // picker must learn about it without waiting for a page reload.
    void this.workspace.refreshLocations(location).catch(() => {});
    return sessionID;
  }

  async finishDraftSession(id, sessionID) {
    const lifecycleEpoch = this.lifecycleEpoch;
    this.deleteDraft(id);
    this.selectSession(sessionID);
    await this.loadSession(sessionID, { force: true });
    if (!this.ownsLifecycle(lifecycleEpoch)) return;
  }

  async slashSkillCompletions(directory, search = "", options = {}) {
    const response = await api.skills({ directory, search: search || null }, options);
    return response.data || [];
  }

  async slashMcpCompletions(sessionID, directory, search = "") {
    const response = sessionID
      ? await api.sessionMcp(sessionID, false)
      : await api.mcp({ directory, includeTools: false });
    return (response.data || [])
      .filter((server) => !search || String(server.name || "").toLowerCase().includes(search.toLowerCase()))
      .map((server) => ({
        name: server.name,
        description: `${server.transport || "MCP"} · ${server.status || (server.enabled ? "enabled" : "disabled")}`,
      }));
  }

  async runSlashCommand(text, { sessionID = null, draftID = null, directory = "" } = {}) {
    const parsed = parseSlashCommand(text);
    if (!parsed) return { handled: false };
    const { name, args } = parsed;
    if (store.getState().commands.some((command) => command.name === name)) rememberCommand(name);
    if (name === "shortcuts" || name === "?") {
      if (args) return slashUsage(this, name === "?" ? "?" : "/shortcuts");
      this.showShortcutHelp();
      return { handled: true };
    }
    if (name === "image") {
      if (args) {
        this.notice("Browser image attachments use the file picker, drag and drop, or paste. Use /image without a path.");
        return { handled: true, clear: false };
      }
      return { handled: true, action: "image" };
    }
    if (name === "new") {
      if (args) return slashUsage(this, "/new");
      if (draftID) this.deleteDraft(draftID);
      this.createDraft({ location: directory || null });
      return { handled: true };
    }
    if (name === "model") {
      if (args) return slashUsage(this, "/model");
      requestAnimationFrame(() => this.focusModelSelector());
      return { handled: true };
    }
    if (name === "skill") {
      const [skillName, prompt] = splitFirstArgument(args);
      if (!skillName) {
        this.notice("Usage: /skill <name> [prompt]");
        return { handled: true, clear: false };
      }
      if (sessionID) {
        await this.activateSkill(sessionID, skillName, prompt || null);
        await this.refreshQueue(sessionID);
        this.notice(`Activated skill: ${skillName}`);
        return { handled: true };
      }
      if (draftID) {
        const available = await this.slashSkillCompletions(directory, skillName);
        if (!available.some((skill) => skill.name === skillName)) {
          this.notice(`Unknown skill: ${skillName}`);
          return { handled: true, clear: false };
        }
        const createdID = await this.createSessionFromDraft(draftID, {
          titleText: prompt ? null : `Use ${skillName}`,
        });
        try {
          await this.activateSkill(createdID, skillName, prompt || null);
          this.notice(`Activated skill: ${skillName}`);
        } finally {
          await this.finishDraftSession(draftID, createdID);
        }
        return { handled: true };
      }
    }
    if (!sessionID) {
      this.notice(`/${name} is available after a session starts.`);
      return { handled: true, clear: false };
    }
    const session = store.getState().sessions[sessionID];
    if (name === "compact") {
      if (args) return slashUsage(this, "/compact");
      await this.compact(sessionID);
      return { handled: true };
    }
    if (name === "pin") {
      if (args) return slashUsage(this, "/pin");
      await this.patchSession(sessionID, { pinned: !session?.pinned });
      return { handled: true };
    }
    if (name === "info") {
      if (args) return slashUsage(this, "/info");
      await this.openInspector("context");
      return { handled: true };
    }
    if (name === "fork") {
      if (args) return slashUsage(this, "/fork");
      await this.forkSession(sessionID);
      return { handled: true };
    }
    if (name === "title") {
      if (!args) return slashUsage(this, "/title <new-title>");
      await this.patchSession(sessionID, { title: args });
      return { handled: true };
    }
    if (name === "regenerate-title") {
      if (args) return slashUsage(this, "/regenerate-title");
      this.pendingNotice("Regenerating title…");
      const updated = await this.regenerateTitle(sessionID);
      if (updated) this.notice(`Title updated to “${updated.title}”.`);
      return { handled: true };
    }
    if (name === "rewind") {
      if (args) return slashUsage(this, "/rewind");
      if (!this.openRewind(sessionID)) this.notice("Stop the current turn before going back.");
      return { handled: true };
    }
    if (name === "tree") {
      if (args) return slashUsage(this, "/tree");
      await this.openInspector("tree");
      return { handled: true };
    }
    if (name === "tools") {
      if (args) return slashUsage(this, "/tools");
      await this.openInspector("tools");
      return { handled: true };
    }
    if (name === "mcp") {
      await this.openInspector("mcp", args ? { serverName: args.split(/\s+/)[0] } : {});
      return { handled: true };
    }
    if (name === "queue") {
      if (args) return slashUsage(this, "/queue");
      this.focusQueueEditor();
      return { handled: true };
    }
    if (name === "ps") {
      if (args) return slashUsage(this, "/ps");
      await this.openInspector("process");
      return { handled: true };
    }
    this.notice(`Unknown command: /${name}`);
    return { handled: true, clear: false };
  }

  async submitPrompt(sessionID, { text, attachments = [], delivery = "steer", coldCompaction = null }) {
    if (!text.trim() && !attachments.length) return;
    text = expandPastes(text);
    this.workspace.require(sessionID);
    const lifecycleEpoch = this.lifecycleEpoch;
    const before = store.getState();
    const previousSession = before.sessions[sessionID] || null;
    const previousActiveIndex = before.sessionOrder.indexOf(sessionID);
    const previousArchivedIndex = before.archivedOrder.indexOf(sessionID);
    const inputID = `inp_${randomUUID()}`;
    this.promptSnapshotGeneration.set(sessionID, (this.promptSnapshotGeneration.get(sessionID) || 0) + 1);
    const prompt = { text, attachments: promptAttachments(attachments) };
    const previousRuntime = before.active?.[sessionID];
    const steering = delivery === "steer" && ["running", "stopping", "waiting_input"].includes(previousRuntime?.state);
    if (coldCompaction && (delivery !== "steer" || steering)) {
      throw new Error("Cold compaction is only available when starting an idle session.");
    }
    const optimistic = {
      id: inputID,
      prompt,
      delivery,
      steering,
      ...(coldCompaction ? { coldCompaction } : {}),
      previousTurnID: steering ? previousRuntime?.turnID ?? null : null,
      previousInputID: steering ? previousRuntime?.inputID ?? null : null,
      timeCreated: new Date().toISOString(),
      optimistic: true,
    };
    if (previousSession?.archivedAt) {
      store.setState((state) => {
        const session = state.sessions[sessionID];
        if (!session) return state;
        return installSessionSummary(
          state,
          { ...session, archivedAt: null },
          { moveToFront: true },
        );
      });
    }
    if (delivery === "steer") {
      store.setState((state) => {
        let next = state;
        const session = state.sessions[sessionID];
        if (session) {
          next = installSessionSummary(
            state,
            {
              ...session,
              coldCompaction: null,
              time: { ...session.time, lastUserMessage: optimistic.timeCreated },
            },
            { moveToFront: true },
          );
        }
        const current = next.sessionData[sessionID] || {};
        return {
          ...next,
          sessionData: {
            ...next.sessionData,
            [sessionID]: {
              ...current,
              liveAssistants: anchorLiveItems(current.liveAssistants, inputID),
              liveTools: anchorLiveItems(current.liveTools, inputID),
              turnBoundaries: steering && optimistic.previousTurnID != null
                ? { ...(current.turnBoundaries || {}),
                  [turnBoundaryKey(optimistic.previousTurnID, optimistic.previousInputID)]:
                    liveItemBoundary(current, optimistic.previousTurnID, optimistic.previousInputID) || inputID }
                : current.turnBoundaries,
              submissionOrder: [...(current.submissionOrder || []), inputID],
              pendingSubmissions: {
                ...(current.pendingSubmissions || {}),
                [inputID]: transitionInput(optimistic, { status: "sending" }),
              },
              lastError: null,
            },
          },
        };
      });
      try {
        return await this.sendPendingPrompt(sessionID, inputID, { rejectToComposer: true });
      } catch (error) {
        if (previousSession) store.setState((state) => {
          const current = state.sessions[sessionID];
          if (!current || current.time?.lastUserMessage !== optimistic.timeCreated) return state;
          return restoreSessionSummary(state, {
            ...current,
            archivedAt: previousSession.archivedAt,
            coldCompaction: previousSession.coldCompaction,
            time: { ...current.time, lastUserMessage: previousSession.time?.lastUserMessage },
          }, previousActiveIndex, previousArchivedIndex);
        });
        this.workspace.handleError(error);
        throw error;
      }
    } else {
      const queue = store.getState().sessionData[sessionID]?.queue;
      if (queue) {
        this.installQueue(
          sessionID,
          {
            ...queue,
            items: [
              ...queue.items,
              {
                id: inputID,
                prompt,
                delivery,
                paused: false,
                createdAt: optimistic.timeCreated,
                state: "admitted",
              },
            ],
          },
          { authoritative: false },
        );
      }
    }
    try {
      await api.admitPrompt(sessionID, {
        id: inputID,
        prompt,
        delivery,
        resume: true,
      });
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      store.setState((state) => {
        const current = state.sessionData[sessionID];
        if (current?.livePrompt?.id !== inputID || !current.livePrompt.optimistic) return state;
        return { ...state, sessionData: { ...state.sessionData, [sessionID]: {
          ...current, livePrompt: { ...current.livePrompt, optimistic: false },
        } } };
      });
      this.schedule(`queue:${sessionID}`, SUMMARY_REFRESH_MS, () => this.refreshQueue(sessionID));
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      const queued = store.getState().sessionData[sessionID]?.queue;
      if (queued?.items?.some((item) => item.id === inputID)) {
        this.installQueue(
          sessionID,
          { ...queued, items: queued.items.filter((item) => item.id !== inputID) },
          { authoritative: false },
        );
      }
      store.setState((state) => {
        const current = state.sessionData[sessionID] || {};
        let next = {
          ...state,
          sessionData: {
            ...state.sessionData,
            [sessionID]: {
              ...current,
              livePrompt: current.livePrompt?.id === inputID ? null : current.livePrompt,
            },
          },
        };
        if (previousSession && (delivery === "steer" || previousSession.archivedAt)) {
          next = restoreSessionSummary(
            next,
            previousSession,
            previousActiveIndex,
            previousArchivedIndex,
          );
        }
        return next;
      });
      this.workspace.handleError(error);
      await this.refreshQueue(sessionID).catch(() => {});
      throw error;
    }
  }

  async retryPendingPrompt(sessionID, inputID) {
    this.workspace.require(sessionID);
    return this.sendPendingPrompt(sessionID, inputID);
  }

  async recoverPendingSubmissions(sessionID, { inputID = null } = {}) {
    const lifecycleEpoch = this.lifecycleEpoch;
    const pending = store.getState().sessionData[sessionID]?.pendingSubmissions || {};
    await Promise.all(Object.values(pending).filter((item) =>
      (!inputID || item.id === inputID) && item.status !== "sending" && item.status !== "failed").map(async (item) => {
      // Input outcomes are monotonic. Activity for another input does not invalidate this read.
      const owns = () => this.ownsLifecycle(lifecycleEpoch) &&
        Boolean(store.getState().sessionData[sessionID]?.pendingSubmissions?.[item.id]);
      try {
        const response = await api.inputStatus(sessionID, item.id);
        if (!owns()) return;
        store.setState((state) => {
          const data = state.sessionData[sessionID] || {};
          const next = response.data?.state === "removed"
            ? removePendingSubmission(data, item.id, { releaseAnchors: true })
            : updatePendingSubmission(data, item.id, { status: inputStatusObservation(response.data) });
          return next === data ? state : { ...state, sessionData: { ...state.sessionData, [sessionID]: next } };
        });
        if (response.data?.settled) await this.refreshMessages(sessionID, { tail: true });
      } catch (error) {
        if (!owns() || !(error instanceof ApiError) || error.status !== 404) return;
        store.setState((state) => {
          const data = state.sessionData[sessionID] || {};
          const submission = data.pendingSubmissions?.[item.id];
          if (!submission) return state;
          const next = updatePendingSubmission(data, item.id, { status: "checking" });
          return { ...state, sessionData: { ...state.sessionData, [sessionID]: next } };
        });
      }
    }));
  }

  editFailedSubmission(sessionID, inputID) {
    const submission = store.getState().sessionData[sessionID]?.pendingSubmissions?.[inputID];
    if (!["failed", "outcome-unknown"].includes(submission?.status)) return;
    updateSessionComposerDraft(sessionID, (current) => mergeRecoveredDraft(
      current, submission.prompt.text, submission.prompt.attachments || [], imageUploadEntries(`session:${sessionID}`),
    ));
    store.setState((state) => ({ ...state, sessionData: {
      ...state.sessionData,
      [sessionID]: removePendingSubmission(state.sessionData[sessionID] || {}, inputID, {
        releaseAnchors: !submission.lifecycle?.saved && !(state.sessionData[sessionID]?.messages || []).some((message) =>
          message.type === "user" && message.inputID === inputID),
      }),
    } }));
  }

  async sendPendingPrompt(sessionID, inputID, { rejectToComposer = false } = {}) {
    const lifecycleEpoch = this.lifecycleEpoch;
    const submission = store.getState().sessionData[sessionID]?.pendingSubmissions?.[inputID];
    if (!submission) return;
    const update = (patch) => store.setState((state) => {
      const data = state.sessionData[sessionID] || {};
      const next = updatePendingSubmission(data, inputID, patch);
      return next === data ? state : { ...state, sessionData: { ...state.sessionData, [sessionID]: next } };
    });
    update({ status: "sending", error: null });
    try {
      const response = await api.admitPrompt(sessionID, {
        id: inputID, prompt: submission.prompt, delivery: submission.delivery, resume: true,
        ...(submission.coldCompaction ? { coldCompaction: submission.coldCompaction } : {}),
      });
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
      if (response.data?.state === "removed") update({ status: "failed", error: "This input was removed from the queue." });
      else {
        update({ status: inputStatusObservation(response.data) });
        // An idempotent receipt only reports promotion. Its original turn may
        // already be complete, with no remaining live event to update this tab.
        if (!rejectToComposer) await this.recoverPendingSubmissions(sessionID, { inputID });
      }
      this.schedule(`queue:${sessionID}`, SUMMARY_REFRESH_MS, () => this.refreshQueue(sessionID));
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
      if (error instanceof ApiError && error.status === 401) {
        if (rejectToComposer) {
          store.setState((state) => ({ ...state, sessionData: {
            ...state.sessionData,
            [sessionID]: removePendingSubmission(state.sessionData[sessionID] || {}, inputID, { releaseAnchors: true }),
          }, auth: { required: true, token: null } }));
          api.setToken(null);
          throw error;
        }
        update({ status: "checking", error: errorMessage(error) });
        store.setState((state) => ({ ...state, auth: { required: true, token: null } }));
        api.setToken(null);
        return;
      }
      const current = store.getState().sessionData[sessionID];
      const observed = current?.pendingSubmissions?.[inputID];
      if (!observed) return;
      let missing = false;
      try {
        const response = await api.inputStatus(sessionID, inputID);
        if (!this.ownsLifecycle(lifecycleEpoch)) return;
        if (response.data?.state === "removed") update({ status: "failed", error: "This input was removed from the queue." });
        else {
          update({ status: inputStatusObservation(response.data) });
          if (response.data?.settled) await this.refreshMessages(sessionID, { tail: true });
        }
        this.scheduleMessageRefresh(sessionID, 0);
        this.schedule(`queue:${sessionID}`, SUMMARY_REFRESH_MS, () => this.refreshQueue(sessionID));
        return;
      } catch (statusError) {
        missing = statusError instanceof ApiError && statusError.status === 404;
      }
      const latest = store.getState().sessionData[sessionID];
      const latestSubmission = latest?.pendingSubmissions?.[inputID];
      if (!latestSubmission || !["sending", "checking"].includes(latestSubmission.status)) return;
      if (missing && error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408) {
        if (rejectToComposer) {
          store.setState((state) => ({ ...state, sessionData: {
            ...state.sessionData,
            [sessionID]: removePendingSubmission(state.sessionData[sessionID] || {}, inputID, { releaseAnchors: true }),
          } }));
          this.workspace.handleError(error);
          throw error;
        }
        this.workspace.handleError(error);
        update({ status: "failed", error: errorMessage(error) });
      } else {
        // Admission events can arrive before the admission is committed.
        store.setState((state) => {
          const data = state.sessionData[sessionID] || {};
          const pending = data.pendingSubmissions?.[inputID];
          if (!pending || !["sending", "checking"].includes(pending.status)) return state;
          const next = updatePendingSubmission(data, inputID, { status: "checking", error: errorMessage(error) });
          return { ...state, sessionData: { ...state.sessionData, [sessionID]: next } };
        });
      }
    }
  }

  async interrupt(sessionID, executionID = store.getState().active[sessionID]?.executionID) {
    const lifecycleEpoch = this.lifecycleEpoch;
    const prior = store.getState().active[sessionID] || null;
    if (!executionID || prior?.executionID !== executionID || !["running", "waiting_input"].includes(prior.state)) return null;
    const optimistic = { ...prior, state: "stopping" };
    store.setState((state) => ({
      ...state,
      active: { ...state.active, [sessionID]: optimistic },
    }));
    const rollback = () => store.setState((state) => state.active[sessionID] === optimistic
      ? { ...state, active: { ...state.active, [sessionID]: prior } }
      : state);
    try {
      const response = await api.interrupt(sessionID, executionID);
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      if (!response.data?.interrupted) rollback();
      return response.data;
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      rollback();
      throw error;
    }
  }

  selectedStopTarget() {
    const state = store.getState();
    const sessionID = state.ui.selectedSessionID;
    const runtime = sessionID ? state.active[sessionID] : null;
    return sessionID && runtime?.executionID && ["running", "waiting_input"].includes(runtime.state)
      ? { sessionID, executionID: runtime.executionID } : null;
  }

  interruptSelectedSession(target = this.selectedStopTarget()) {
    const current = this.selectedStopTarget();
    if (!target || !current || target.sessionID !== current.sessionID || target.executionID !== current.executionID) return false;
    void this.interrupt(target.sessionID, target.executionID).catch((error) => this.notice(errorMessage(error)));
    return true;
  }

  /** Runs a command for the user. The model reads its output with the next prompt. */
  async runShell(sessionID, command) {
    this.workspace.require(sessionID);
    await api.shell(sessionID, expandPastes(command));
  }

  async runDraftShell(draftID, command) {
    const sessionID = await this.createSessionFromDraft(draftID, { titleText: null });
    if (!sessionID) return;
    try { await this.runShell(sessionID, command); }
    finally { await this.finishDraftSession(draftID, sessionID); }
  }

  /**
   * Marks an earlier message in the conversation. With `entryID` that message is chosen at once.
   * Returns whether the conversation on screen can go back now.
   */
  openRewind(sessionID = store.getState().ui.selectedSessionID, entryID = null) {
    const state = store.getState();
    const data = state.sessionData[sessionID];
    if (!sessionID || !state.connection.current || !data?.loaded || state.ui.rewind) return false;
    if (!["idle", "error", undefined].includes(state.active[sessionID]?.state)) return false;
    const show = () => store.setState((current) => ({ ...current, ui: { ...current.ui, rewind: { sessionID, entryID } } }));
    if (data.hasNewerMessages && !entryID) void this.loadLatestMessages(sessionID).then(show, (error) => this.notice(errorMessage(error)));
    else show();
    return true;
  }

  closeRewind() {
    if (store.getState().ui.rewind) store.setState((state) => ({ ...state, ui: { ...state.ui, rewind: null } }));
  }

  /** Continues after an answer, or before a prompt, which goes back to the editor. */
  async rewind(sessionID, entryID) {
    // The tree is otherwise loaded only once its inspector has been open.
    const lifecycleEpoch = this.lifecycleEpoch;
    const response = await api.tree(sessionID, { limit: 200 });
    if (!this.ownsLifecycle(lifecycleEpoch)) return null;
    this.inspectorState.installLatestTree(sessionID, response.data);
    return this.navigateTree(sessionID, entryID);
  }

  async compact(sessionID) {
    this.workspace.require(sessionID);
    const lifecycleEpoch = this.lifecycleEpoch;
    const previous = store.getState().active[sessionID] || null;
    const startedAt = new Date().toISOString();
    store.setState((state) => ({
      ...state,
      active: {
        ...state.active,
        [sessionID]: {
          state: "running",
          turnID: null,
          startedAt,
          activity: "Compacting",
        },
      },
    }));
    try {
      const response = await api.compact(sessionID);
      return this.ownsLifecycle(lifecycleEpoch) ? response : null;
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      store.setState((state) => {
        const current = state.active[sessionID];
        if (current?.startedAt !== startedAt || current?.activity !== "Compacting") return state;
        const active = { ...state.active };
        if (previous) active[sessionID] = previous;
        else delete active[sessionID];
        return { ...state, active };
      });
      throw error;
    }
  }

  async upload(file, sessionID = null) {
    const limit = store.getState().capabilities?.limits?.maxAttachmentBytes;
    if (limit && file.size > limit) throw new Error(`Attachment is larger than the ${Math.round(limit / 1048576)} MB server limit.`);
    const response = await api.upload(file, sessionID);
    return response.data;
  }

  async patchQueue(sessionID, operations) {
    const queue = store.getState().sessionData[sessionID]?.queue;
    if (!queue) return;
    const generation = (this.queueMutationGeneration.get(sessionID) || 0) + 1;
    const lifecycleEpoch = this.lifecycleEpoch;
    this.queueMutationGeneration.set(sessionID, generation);
    const pending = this.queuePendingMutations.get(sessionID) || [];
    if (!this.queueServerRevisions.has(sessionID)) {
      this.queueServerRevisions.set(
        sessionID,
        Math.max(0, (queue.revision || 0) - pending.length),
      );
    }
    const mutation = { generation, operations, lifecycleEpoch };
    this.queuePendingMutations.set(sessionID, [...pending, mutation]);
    this.installQueue(
      sessionID,
      {
        ...applyQueueOperations(queue, operations),
        revision: (queue.revision || 0) + 1,
      },
      { authoritative: false },
    );

    const prior = this.queueMutationChains.get(sessionID) || Promise.resolve();
    const task = prior.catch(() => {}).then(async () => {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      const expectedRevision = this.queueServerRevisions.get(sessionID) || 0;
      try {
        const response = await api.patchQueue(sessionID, { expectedRevision, operations });
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        const remaining = (this.queuePendingMutations.get(sessionID) || [])
          .filter((item) => item.generation !== generation);
        if (remaining.length) this.queuePendingMutations.set(sessionID, remaining);
        else this.queuePendingMutations.delete(sessionID);
        this.installAuthoritativeQueue(sessionID, response.data);
        return response.data;
      } catch (error) {
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        const remaining = (this.queuePendingMutations.get(sessionID) || [])
          .filter((item) => item.generation !== generation);
        if (remaining.length) this.queuePendingMutations.set(sessionID, remaining);
        else this.queuePendingMutations.delete(sessionID);
        try {
          const refreshed = await api.queue(sessionID);
          if (!this.ownsLifecycle(lifecycleEpoch)) return null;
          this.installAuthoritativeQueue(sessionID, refreshed.data);
        } catch {
          // A later SSE/resync will reconcile if the recovery read also fails.
        }
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        if (error instanceof ApiError && error.code === "queue_revision_conflict") {
          this.notice("Queue changed elsewhere. Refreshed the current order.");
          return null;
        }
        throw error;
      }
    });
    const chained = task.finally(() => {
      if (this.queueMutationChains.get(sessionID) === chained) {
        this.queueMutationChains.delete(sessionID);
      }
    });
    this.queueMutationChains.set(sessionID, chained);
    return chained;
  }

  async resumeQueue(sessionID) {
    try { this.installAuthoritativeQueue(sessionID, (await api.resumeQueue(sessionID)).data); }
    catch (error) { this.notice(errorMessage(error)); }
  }

  async recoverQueue(sessionID, holdID) {
    const state = store.getState();
    const recovery = state.sessionData[sessionID]?.queue?.recovery;
    if (!state.connection.current || !recovery || !holdID || recovery.id !== holdID || this.queueRecoveryRequests.has(sessionID)) return null;
    if (recovery.interruptedInputIDs?.length && !window.confirm(
      "Interrupted command outcomes are unknown. Check external effects first. This resumes saved queued work only. It does not retry the interrupted prompt. Continue?",
    )) return null;
    const request = { lifecycleEpoch: this.lifecycleEpoch, holdID };
    this.queueRecoveryRequests.set(sessionID, request);
    this.setSessionField(sessionID, "queueRecoveryPending", true);
    try {
      const response = await api.recoverQueue(sessionID, holdID);
      if (!this.ownsLifecycle(request.lifecycleEpoch)) return null;
      if (response.data.recovery?.id !== holdID) {
        const acknowledged = this.acknowledgedRecoveryIDs.get(sessionID) || new Set();
        acknowledged.add(holdID);
        this.acknowledgedRecoveryIDs.set(sessionID, acknowledged);
      }
      // Another restart may have installed a new hold while this request ran.
      if (store.getState().sessionData[sessionID]?.queue?.recovery?.id !== holdID) return null;
      this.installAuthoritativeQueue(sessionID, response.data);
      return response.data;
    } catch (error) {
      if (this.ownsLifecycle(request.lifecycleEpoch)) this.notice(errorMessage(error));
      return null;
    } finally {
      if (this.queueRecoveryRequests.get(sessionID) === request) {
        this.queueRecoveryRequests.delete(sessionID);
        this.setSessionField(sessionID, "queueRecoveryPending", false);
      }
    }
  }

  async patchSession(sessionID, patch) {
    return patchSession(this, sessionID, patch);
  }

  regenerateTitle(sessionID) {
    this.workspace.require(sessionID);
    const pending = this.titleRequests.get(sessionID);
    if (pending) return pending;
    const lifecycleEpoch = this.lifecycleEpoch;
    const previous = this.sessionMutationChains.get(sessionID) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => this.ownsLifecycle(lifecycleEpoch)
      ? this.regenerateTitleRequest(sessionID) : null);
    const chained = task.finally(() => {
      if (this.titleRequests.get(sessionID) === chained) this.titleRequests.delete(sessionID);
      if (this.sessionMutationChains.get(sessionID) === chained) this.sessionMutationChains.delete(sessionID);
    });
    this.titleRequests.set(sessionID, chained);
    this.sessionMutationChains.set(sessionID, chained);
    return chained;
  }

  async regenerateTitleRequest(sessionID) {
    const lifecycleEpoch = this.lifecycleEpoch;
    let response;
    try {
      response = await api.regenerateTitle(sessionID);
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      throw error;
    }
    if (!this.ownsLifecycle(lifecycleEpoch)) return null;
    if (response?.data?.id !== sessionID || !response.data.title) throw new Error("Invalid title response.");
    this.titleMutationGeneration.set(sessionID, (this.titleMutationGeneration.get(sessionID) || 0) + 1);
    store.setState((state) => {
      let summary = { ...(state.sessions[sessionID] || response.data), title: response.data.title };
      for (const mutation of this.sessionPendingMutations.get(sessionID) || []) {
        summary = optimisticSessionPatch(summary, mutation.patch);
      }
      return mergeSessionSummary(state, summary);
    });
    return response.data;
  }

  async forkSession(sessionID, options = {}) {
    const lifecycleEpoch = this.lifecycleEpoch;
    this.pendingNotice("Forking session…");
    try {
      const response = await api.forkSession(sessionID, options);
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      store.setState((state) => installSessionSummary(state, response.data, { moveToFront: true }));
      this.selectSession(response.data.id);
      await this.loadSession(response.data.id, { force: true });
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      void this.refreshSessionLists().catch(() => {});
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      this.clearNotice();
      throw error;
    }
  }

  async replyPermission(sessionID, requestID, reply, message = null) {
    const lifecycleEpoch = this.lifecycleEpoch;
    this.resolveHumanInputOptimistically(sessionID, "permissions", requestID);
    try {
      await api.replyPermission(sessionID, requestID, { reply, message: message || null });
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refreshHumanInput(sessionID).catch(() => {});
      throw error;
    }
  }

  async replyQuestion(sessionID, requestID, answers) {
    const lifecycleEpoch = this.lifecycleEpoch;
    this.resolveHumanInputOptimistically(sessionID, "questions", requestID);
    try {
      await api.replyQuestion(sessionID, requestID, answers);
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refreshHumanInput(sessionID).catch(() => {});
      throw error;
    }
  }

  async rejectQuestion(sessionID, requestID) {
    const lifecycleEpoch = this.lifecycleEpoch;
    this.resolveHumanInputOptimistically(sessionID, "questions", requestID);
    try {
      await api.rejectQuestion(sessionID, requestID);
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refreshHumanInput(sessionID).catch(() => {});
      throw error;
    }
  }

  resolveHumanInputOptimistically(sessionID, field, requestID) {
    this.humanInputGeneration.set(
      sessionID,
      (this.humanInputGeneration.get(sessionID) || 0) + 1,
    );
    const data = store.getState().sessionData[sessionID] || {};
    const permissions = field === "permissions"
      ? (data.permissions || []).filter((item) => item.id !== requestID)
      : data.permissions || [];
    const questions = field === "questions"
      ? (data.questions || []).filter((item) => item.id !== requestID)
      : data.questions || [];
    this.installHumanInput(sessionID, permissions, questions);
  }

  async toggleTool(sessionID, toolName, enabled) {
    this.inspectorState.invalidateRequest(sessionID, "config:tools");
    const current = store.getState().sessionData[sessionID]?.tools || [];
    const key = `${sessionID}:${toolName}`;
    const generation = (this.toolMutationGeneration.get(key) || 0) + 1;
    const lifecycleEpoch = this.lifecycleEpoch;
    this.toolMutationGeneration.set(key, generation);
    if (current.length) {
      this.setSessionField(
        sessionID,
        "tools",
        current.map((tool) => tool.name === toolName ? { ...tool, enabled } : tool),
      );
    }
    const prior = this.toolMutationChains.get(sessionID) || Promise.resolve();
    const task = prior.catch(() => {}).then(async () => {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      try {
        const response = await api.patchTools(
          sessionID,
          enabled ? { enabled: [toolName], disabled: [] } : { enabled: [], disabled: [toolName] },
        );
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        if (
          this.toolMutationGeneration.get(key) === generation &&
          Array.isArray(response.data?.enabled)
        ) {
          const effective = new Set(response.data.enabled);
          const tools = store.getState().sessionData[sessionID]?.tools || [];
          this.setSessionField(
            sessionID,
            "tools",
            tools.map((tool) => tool.name === toolName
              ? { ...tool, enabled: effective.has(toolName) }
              : tool),
          );
        }
        return response.data;
      } catch (error) {
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.toolMutationGeneration.get(key) === generation) {
          await this.refreshTools(sessionID).catch(() => {});
          if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        }
        throw error;
      }
    });
    const chained = task.finally(() => {
      if (this.toolMutationChains.get(sessionID) === chained) {
        this.toolMutationChains.delete(sessionID);
      }
    });
    this.toolMutationChains.set(sessionID, chained);
    return chained;
  }

  async activateSkill(sessionID, skillName, prompt = null) {
    this.workspace.require(sessionID);
    const lifecycleEpoch = this.lifecycleEpoch;
    this.inspectorState.invalidateRequest(sessionID, "config:skills");
    const skills = store.getState().sessionData[sessionID]?.skills;
    const candidate = skills?.available?.find((skill) => skill.name === skillName) || null;
    if (skills && candidate && !(skills.active || []).some((skill) => skill.name === skillName)) {
      this.setSessionField(sessionID, "skills", {
        ...skills,
        active: [...(skills.active || []), { ...candidate, active: true }],
      });
    }
    try {
      const response = await api.activateSkill(sessionID, skillName, prompt);
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      if (skills && response.data?.activated) {
        const current = store.getState().sessionData[sessionID]?.skills || skills;
        this.setSessionField(sessionID, "skills", {
          ...current,
          active: [
            ...(current.active || []).filter((skill) => skill.name !== skillName),
            response.data.activated,
          ],
        });
      }
      return response.data;
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refreshSkills(sessionID).catch(() => {});
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      throw error;
    }
  }

  async patchMcp(sessionID, serverName, patch) {
    this.inspectorState.invalidateRequest(sessionID, "config:mcp");
    const current = store.getState().sessionData[sessionID]?.mcp || [];
    const key = `${sessionID}:${serverName}`;
    const generation = (this.mcpMutationGeneration.get(key) || 0) + 1;
    const lifecycleEpoch = this.lifecycleEpoch;
    this.mcpMutationGeneration.set(key, generation);
    if (current.length) {
      this.setSessionField(
        sessionID,
        "mcp",
        current.map((server) => server.name === serverName
          ? {
              ...server,
              ...(Object.prototype.hasOwnProperty.call(patch, "enabled") ? { enabled: patch.enabled } : {}),
              ...(Array.isArray(patch.enabledTools) ? { enabledTools: patch.enabledTools } : {}),
              ...(Array.isArray(patch.disabledTools) ? { disabledTools: patch.disabledTools } : {}),
            }
          : server),
      );
    }
    const prior = this.mcpMutationChains.get(key) || Promise.resolve();
    const task = prior.catch(() => {}).then(async () => {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      try {
        const response = await api.patchMcp(sessionID, serverName, patch);
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.mcpMutationGeneration.get(key) === generation) {
          this.schedule(`mcp:${sessionID}`, SUMMARY_REFRESH_MS, () => this.refreshMcp(sessionID));
        }
        return response.data;
      } catch (error) {
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.mcpMutationGeneration.get(key) === generation) {
          await this.refreshMcp(sessionID).catch(() => {});
          if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        }
        throw error;
      }
    });
    const chained = task.finally(() => {
      if (this.mcpMutationChains.get(key) === chained) {
        this.mcpMutationChains.delete(key);
      }
    });
    this.mcpMutationChains.set(key, chained);
    return chained;
  }

  async setSelection(sessionID, provider, model, reasoningEffort) {
    this.workspace.require(sessionID);
    const previous = store.getState().sessions[sessionID]?.selection || null;
    const previousContextUsage = store.getState().sessionData[sessionID]?.contextUsage || null;
    const generation = (this.selectionGeneration.get(sessionID) || 0) + 1;
    const lifecycleEpoch = this.lifecycleEpoch;
    this.selectionGeneration.set(sessionID, generation);
    const desired = {
      provider,
      model,
      reasoningEffort: reasoningEffort || null,
    };
    this.pendingSelections.set(sessionID, desired);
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

    const prior = this.selectionMutationChains.get(sessionID) || Promise.resolve();
    const task = prior.catch(() => {}).then(async () => {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      try {
        const response = await api.selectModel(sessionID, desired);
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.selectionGeneration.get(sessionID) === generation) {
          this.pendingSelections.delete(sessionID);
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
          this.schedule(`summary:${sessionID}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(sessionID));
        }
        return response.data;
      } catch (error) {
        if (!this.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.selectionGeneration.get(sessionID) === generation) {
          this.pendingSelections.delete(sessionID);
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
          this.schedule(`summary:${sessionID}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(sessionID));
        }
        throw error;
      }
    });
    const chained = task.finally(() => {
      if (this.selectionMutationChains.get(sessionID) === chained) {
        this.selectionMutationChains.delete(sessionID);
      }
    });
    this.selectionMutationChains.set(sessionID, chained);
    return chained;
  }

  async cycleReasoningEffort() {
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
        this.notice("Thinking effort can be changed when the current turn settles.");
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
    if (draftID) this.updateDraft(draftID, { reasoningEffort: next });
    if (sessionID) await this.setSelection(sessionID, provider, model, next);
    this.notice(`Thinking effort: ${next}`);
    return true;
  }

  focusQueueEditor() {
    const queue = document.querySelector(".queue-editor");
    if (!queue) {
      this.notice("No queued messages.");
      return false;
    }
    queue.scrollIntoView({ block: "nearest" });
    queue.querySelector("textarea, button, select")?.focus();
    return true;
  }

  focusModelSelector() {
    const model = document.querySelector(".model-picker__trigger");
    if (!model || model.disabled) {
      this.notice("Model selection is available when the session is idle.");
      return false;
    }
    model.focus();
    model.click();
    return true;
  }

  showShortcutHelp() {
    this.notice("⌘K / Ctrl+K commands · ⇧⌘O / ⇧Ctrl+O new session · ⌘B / Ctrl+B sessions · Alt+↑/↓ switch parent sessions only · ⌘Enter / Ctrl+Enter background new session · Enter send/steer · Tab queue · ⇧Tab effort · Esc stop · Esc Esc while idle go back to an earlier prompt · @ mention a file · ! run a shell command · ⇧Enter/Ctrl+J/Esc Enter newline · Ctrl+U remove image. In Tree: arrows choose a destination, Enter continues after its preview loads, Escape clears the destination first. Tab stays inside the inspector.");
    return true;
  }

  async openInspector(mode, payload = {}) {
    return openInspector(this, mode, payload);
  }

  backInspector() { return backInspector(this); }

  loadMoreToolCalls(sessionID) { return this.inspectorState.loadMoreToolCalls(sessionID); }

  showLatestToolCalls(sessionID) { return this.inspectorState.showLatestToolCalls(sessionID); }

  revealTreeEntry(sessionID, entryID) { return this.inspectorState.revealTreeEntry(sessionID, entryID); }

  closeInspector() {
    this.inspectorState.close();
  }

  async loadToolCall(sessionID, callID, options = {}) {
    return this.inspectorState.loadToolCall(sessionID, callID, options);
  }

  async selectToolCall(sessionID, callID) {
    return this.inspectorState.selectToolCall(sessionID, callID);
  }

  async loadProcess(processID) {
    return this.inspectorState.loadProcess(processID);
  }

  async refreshProcessOutput(processID) {
    return this.inspectorState.refreshProcessOutput(processID);
  }

  findProcessDetail(processID) {
    return this.inspectorState.findProcessDetail(processID);
  }

  async refreshProcess(processID) {
    return this.inspectorState.refreshProcess(processID);
  }

  async loadFile(sessionID, path, selectionVersion = null) {
    return loadInspectorFile(this, sessionID, path, selectionVersion);
  }

  async treePreview(sessionID, targetID) {
    return this.inspectorState.treePreview(sessionID, targetID);
  }

  clearTreePreview(sessionID) {
    this.inspectorState.clearTreePreview(sessionID);
  }

  async navigateTree(sessionID, targetID, branchSummary = null) {
    return this.inspectorState.navigateTree(sessionID, targetID, branchSummary);
  }

  clearEditorHandoff(sessionID) {
    this.setSessionField(sessionID, "editorHandoff", null);
  }

  async labelTreeEntry(sessionID, entryID, label) {
    return this.inspectorState.labelTreeEntry(sessionID, entryID, label);
  }

  async listToolCalls(sessionID) {
    return this.inspectorState.listToolCalls(sessionID);
  }

  async signalProcess(processID, signal) {
    const lifecycleEpoch = this.lifecycleEpoch;
    const response = await api.processSignal(processID, signal);
    if (!this.ownsLifecycle(lifecycleEpoch)) return;
    const sessionID = response.data.sessionID;
    if (sessionID) {
      await this.refreshProcesses(sessionID);
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
      await this.refreshProcess(processID);
    }
  }

  async sendProcessInput(processID, text) {
    const lifecycleEpoch = this.lifecycleEpoch;
    const response = await api.processStdin(processID, text);
    if (!this.ownsLifecycle(lifecycleEpoch)) return;
    const sessionID = response.data.sessionID;
    if (sessionID) {
      await this.refreshProcesses(sessionID);
      if (!this.ownsLifecycle(lifecycleEpoch)) return;
      await this.refreshProcess(processID);
    }
  }

  switchSession(delta) {
    const state = store.getState();
    const next = adjacentSidebarSessionID(state, delta);
    if (!next || next === state.ui.selectedSessionID) return;
    this.selectSession(next);
    this.prefetchSession(adjacentSidebarSessionID(store.getState(), delta));
  }

  setSidebarView(patch) {
    store.setState((state) => ({ ...state, ui: { ...state.ui, ...patch } }));
  }

  toggleSidebar() {
    store.setState((state) => ({ ...state, ui: { ...state.ui, sidebarOpen: !state.ui.sidebarOpen } }));
  }

  togglePalette(open = !store.getState().ui.commandPaletteOpen) {
    if (open) this.clearNotice();
    store.setState((state) => ({ ...state, ui: { ...state.ui, commandPaletteOpen: open, settingsOpen: open ? false : state.ui.settingsOpen } }));
  }

  toggleSettings(open = !store.getState().ui.settingsOpen) {
    if (open) this.clearNotice();
    store.setState((state) => ({ ...state, ui: { ...state.ui, settingsOpen: open, commandPaletteOpen: open ? false : state.ui.commandPaletteOpen } }));
  }

  updatePreferences(patch) {
    const preferences = normalizePreferences({ ...store.getState().preferences, ...patch });
    store.setState((state) => ({ ...state, preferences }));
    if (!writePreferences(preferences)) this.notice("Settings apply now, but this browser could not save them.");
  }

  resetPreferences() {
    this.updatePreferences(DEFAULT_PREFERENCES);
  }

  async runPaletteCommand(command) {
    const state = store.getState();
    const sessionID = state.ui.selectedSessionID;
    this.togglePalette(false);
    if (command.action === "session.create") return this.createDraft();
    if (command.action === "command.list") return this.showShortcutHelp();
    if (!sessionID) return this.notice("Select a session first.");
    const session = state.sessions[sessionID];
    if (command.name === "rewind") return this.openRewind(sessionID);
    if (command.name === "pin") return this.patchSession(sessionID, { pinned: !session?.pinned });
    if (command.name === "title") {
      const title = window.prompt("Session title", session?.title || "");
      if (title !== null) return this.patchSession(sessionID, { title });
      return;
    }
    if (command.action === "session.title.regenerate") {
      const lifecycleEpoch = this.lifecycleEpoch;
      this.pendingNotice("Regenerating title…");
      try {
        const updated = await this.regenerateTitle(sessionID);
        if (updated) return this.notice(`Title updated to “${updated.title}”.`);
      } catch (error) {
        if (this.ownsLifecycle(lifecycleEpoch)) return this.notice(error?.message || String(error));
      }
      return;
    }
    if (command.action === "session.compact") return this.compact(sessionID);
    if (command.action === "session.get") return this.openInspector("context");
    if (command.action === "session.fork") return this.forkSession(sessionID);
    if (command.action === "session.tree") return this.openInspector("tree");
    if (command.action === "session.tool") return this.openInspector("tools");
    if (command.action === "session.mcp") return this.openInspector("mcp");
    if (command.action === "process.list") return this.openInspector("process");
    if (command.action === "session.skill") return this.openInspector("skills");
    if (command.action === "session.queue") return this.focusQueueEditor();
    if (command.action === "session.selection") return this.focusModelSelector();
    if (command.action === "upload.create") return this.notice("Paste or drop an image into the composer, or use the Image button.");
  }

  escape() {
    const state = store.getState();
    if (state.ui.settingsOpen) {
      this.toggleSettings(false);
      return true;
    }
    if (state.ui.commandPaletteOpen) {
      this.togglePalette(false);
      return true;
    }
    if (state.ui.inspector) {
      this.closeInspector();
      return true;
    }
    if (window.innerWidth <= 760 && state.ui.sidebarOpen) {
      this.toggleSidebar();
      return true;
    }
    return false;
  }

  notice(message) {
    store.setState((state) => ({ ...state, ui: { ...state.ui, notice: message, noticePending: false } }));
    this.schedule("notice", 3200, () => {
      store.setState((state) => ({ ...state, ui: { ...state.ui, notice: null, noticePending: false } }));
    });
  }

  pendingNotice(message) {
    clearTimeout(this.refreshTimers.get("notice"));
    this.refreshTimers.delete("notice");
    store.setState((state) => ({ ...state, ui: { ...state.ui, notice: message, noticePending: true } }));
  }

  clearNotice() {
    clearTimeout(this.refreshTimers.get("notice"));
    this.refreshTimers.delete("notice");
    if (!store.getState().ui.notice) return;
    store.setState((state) => ({ ...state, ui: { ...state.ui, notice: null, noticePending: false } }));
  }

  fail(error) {
    store.setState((state) => ({
      ...state,
      connection: { ...state.connection, status: "error", current: false, error: errorMessage(error) },
    }));
  }

  persistDone() {
    writeDone(store.getState().ui.doneUnreviewed);
  }
}

function inputStatusObservation(input) {
  if (input?.outcomeUnknown) return "outcome-unknown";
  if (input?.settled) return "settled";
  return input?.state === "promoted" ? "reserved" : "accepted";
}

function hydrateActivePrompt(data, activeInput) {
  const current = data.livePrompt;
  const submission = activeInput && data.pendingSubmissions?.[activeInput.id];
  if (submission) {
    if (submission.status === "settled") return data;
    data = updatePendingSubmission(data, activeInput.id, {
      status: "reserved",
      prompt: activeInput.prompt ?? submission.prompt,
      delivery: activeInput.delivery ?? submission.delivery,
      serverTimeCreated: activeInput.timeCreated ?? submission.serverTimeCreated,
    });
  }
  // A read begun after a local submit can still precede its server admission.
  if (current?.optimistic && current.id !== activeInput?.id) return data;
  const pendingPrompts = { ...(data.pendingPrompts || {}) };
  if (activeInput) delete pendingPrompts[activeInput.id];
  const isNew = activeInput && current?.id !== activeInput.id;
  const sequence = isNew ? (data.liveTimelineSequence || 0) + 1 : current?.sequence;
  const anchorPrevious = (items) => Object.fromEntries(Object.entries(items || {}).map(([id, item]) => [
    id, isNew && item.inputID !== activeInput.id
      ? { ...item, beforeInputID: item.beforeInputID || activeInput.id } : item,
  ]));
  return {
    ...data,
    pendingPrompts,
    liveTimelineSequence: isNew ? sequence : data.liveTimelineSequence,
    liveAssistants: anchorPrevious(data.liveAssistants),
    liveTools: anchorPrevious(data.liveTools),
    livePrompt: activeInput && !submission && !messagesContainPrompt(data.messages || [], activeInput)
      ? { ...activeInput, optimistic: false, sequence } : null,
  };
}

function discardRemovedBranchAnchors(data, messages, { complete = false } = {}) {
  const retained = new Set(messages.map((message) => message.inputID).filter(Boolean));
  const referenced = new Set([
    ...Object.keys(data.pendingSubmissions || {}),
    ...Object.values(data.turnBoundaries || {}),
    data.livePrompt?.id,
    ...Object.values(data.liveAssistants || {}).flatMap((item) => [item.inputID, item.beforeInputID]),
    ...Object.values(data.liveTools || {}).flatMap((item) => [item.inputID, item.beforeInputID]),
  ].filter(Boolean));
  const previous = [
    ...(data.messages || []).map((message) => message.inputID),
    ...(data.unloadedInputIDs || []),
    ...(complete ? data.submissionOrder || [] : []),
    ...(complete ? Object.values(data.pendingSubmissions || {}).filter((item) => item.lifecycle?.saved).map((item) => item.id) : []),
  ];
  const unloadedInputIDs = [...new Set(previous.filter((id) => id && referenced.has(id) && !retained.has(id)))];
  // A partial rebase can omit an older input that a later page will restore.
  if (!complete) return unloadedInputIDs.length || data.unloadedInputIDs?.length
    ? { ...data, unloadedInputIDs } : data;
  const removed = new Set(previous.filter((id) => id && !retained.has(id) &&
    (!data.pendingSubmissions?.[id] || data.pendingSubmissions[id].lifecycle?.saved) && data.livePrompt?.id !== id));
  if (!removed.size) return data.unloadedInputIDs?.length ? { ...data, unloadedInputIDs: [] } : data;
  const pendingSubmissions = Object.fromEntries(Object.entries(data.pendingSubmissions || {}).filter(([id]) => !removed.has(id)));
  const keep = (items) => Object.fromEntries(Object.entries(items || {}).flatMap(([id, item]) => {
    if (removed.has(item.inputID)) return [];
    if (!removed.has(item.beforeInputID)) return [[id, item]];
    return item.inputID && (retained.has(item.inputID) || pendingSubmissions[item.inputID])
      ? [[id, { ...item, beforeInputID: null }]] : [];
  }));
  const turnBoundaries = Object.fromEntries(Object.entries(data.turnBoundaries || {}).filter(([, inputID]) => !removed.has(inputID)));
  return {
    ...data,
    unloadedInputIDs: [],
    pendingSubmissions,
    liveAssistants: keep(data.liveAssistants),
    liveTools: keep(data.liveTools),
    turnBoundaries,
    submissionOrder: (data.submissionOrder || []).filter((id) => !removed.has(id)),
  };
}

function reconcileMessageSnapshot(state, sessionID) {
  const data = state.sessionData[sessionID];
  if (!data) return state;
  const messages = data.messages || [];
  const turnID = state.active[sessionID]?.turnID ?? null;
  return {
    ...state,
    sessionData: {
      ...state.sessionData,
      [sessionID]: {
        ...reconcilePendingSubmissions(data, messages),
        livePrompt: reconcileLivePrompt(data.livePrompt, messages),
        liveAssistants: reconcileLiveAssistants(data.liveAssistants || {}, messages, turnID),
        liveTools: reconcileLiveTools(data.liveTools || {}, messages, turnID),
      },
    },
  };
}

function eventInvalidatesMessages(event) {
  return (event.type === "session.message.updated" && Boolean(event.durable)) ||
    ["session.tool.ended", "session.interrupted", "session.runtime.failed", "session.prompt.settled", "session.shell.ended"].includes(event.type) ||
    (event.type === "session.active.changed" && event.data?.state !== "running");
}

function promptAttachments(items) {
  return items.map((item) => ({ type: "file", uri: item.uri, name: item.name, mime: item.mime }));
}

function messagesContainPrompt(messages, livePrompt) {
  return Boolean(
    livePrompt?.id &&
    messages.some((message) => message.type === "user" && message.inputID === livePrompt.id),
  );
}

function reconcileLivePrompt(livePrompt, messages) {
  return livePrompt && !messagesContainPrompt(messages, livePrompt) ? livePrompt : null;
}

function liveEventCoalesceKey(event) {
  return `${event.sessionID || "global"}:${event.type}`;
}

function mergeLatestMessageSnapshot(current, latest) {
  if (!current.length) return latest;
  if (!latest.length) return current;
  const latestIDs = new Set(latest.map((message) => message.id));
  const overlap = current.findIndex((message) => latestIDs.has(message.id));
  if (overlap < 0) return dedupeMessages([...current, ...latest]);
  const older = current.slice(0, overlap).filter((message) => !latestIDs.has(message.id));
  return dedupeMessages([...older, ...latest]);
}

function dedupeMessages(messages) {
  const seen = new Set();
  return messages.filter((message) => {
    if (!message?.id || seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
}

function reconcileLiveAssistants(liveAssistants, messages, activeTurnID = null) {
  let inputID = null;
  const candidates = [];
  const boundaryIndexes = new Map();
  for (const [index, message] of messages.entries()) {
    if (message.type === "user" && message.inputID) boundaryIndexes.set(message.inputID, index);
    if (message.type === "user") inputID = message.inputID || null;
    if (message.type === "assistant") candidates.push({
      id: message.id,
      index,
      inputID: message.inputID || inputID,
      phase: effectiveAssistantPhase(message),
      text: projectedMessageText(message),
      time: Date.parse(message.timeCreated || ""),
    });
  }
  const used = new Set();
  const savedIDs = new Set(messages.map((message) => message.id));
  const next = {};
  for (const [key, live] of Object.entries(liveAssistants)) {
    if (live.entryID) {
      if (!savedIDs.has(live.entryID)) next[key] = live;
      continue;
    }
    // Older events have no canonical entry ID. Keep their fallback within the
    // same input section so repeated text cannot consume another turn's output.
    const liveTime = Date.parse(live.timeCreated || "");
    const matches = candidates.filter((candidate) => {
      if (used.has(candidate.id)) return false;
      if (candidate.phase !== (live.phase || null) || candidate.text !== String(live.content || "")) return false;
      if (live.inputID && candidate.inputID !== live.inputID) return false;
      if (live.beforeInputID && candidate.inputID === live.beforeInputID) return false;
      if (live.beforeInputID && candidate.index >= (boundaryIndexes.get(live.beforeInputID) ?? Infinity)) return false;
      if (!Number.isFinite(liveTime) || !Number.isFinite(candidate.time)) return true;
      return Math.abs(candidate.time - liveTime) <= 2000;
    });
    if (matches.length === 1) {
      used.add(matches[0].id);
      continue;
    }
    if (activeTurnID === null || (live.turnID !== null && live.turnID !== activeTurnID)) {
      if (live.beforeInputID) next[key] = live;
      continue;
    }
    next[key] = live;
  }
  return next;
}

function reconcileLiveTools(liveTools, messages, activeTurnID = null) {
  const persistedCalls = new Set(
    messages.flatMap((message) => (message.toolCalls || []).map((call) => call.id)),
  );
  const persistedResults = new Set(
    messages
      .filter((message) => message.type === "tool" && message.callID)
      .map((message) => message.callID),
  );
  const next = {};
  for (const [callID, live] of Object.entries(liveTools)) {
    if (persistedResults.has(callID)) continue;
    // Call checkpoints can precede saved results, including after turn settlement.
    if (persistedCalls.has(callID) && !["pending", "running"].includes(live.status)) {
      next[callID] = live;
      continue;
    }
    if (activeTurnID === null || (live.turnID !== null && live.turnID !== activeTurnID)) {
      if (live.beforeInputID) next[callID] = live;
      continue;
    }
    next[callID] = live;
  }
  return next;
}

function mergeLiveToolSnapshot(current, calls, observedRevisions = null) {
  const liveTools = { ...(current.liveTools || {}) };
  let sequence = current.liveTimelineSequence || 0;
  for (const call of calls) {
    if (!call?.id) continue;
    const previous = liveTools[call.id];
    const snapshotRevision = Number.isFinite(call.callRevision) ? call.callRevision : null;
    if (observedRevisions && (previous?.callRevision || 0) >
        (snapshotRevision ?? observedRevisions.get(call.id) ?? 0)) continue;
    if (!previous) sequence += 1;
    liveTools[call.id] = {
      callID: call.id,
      callRevision: Math.max(previous?.callRevision || 0, snapshotRevision || 0),
      sequence: previous?.sequence ?? sequence,
      status: ["pending", "running"].includes(call.status) ? "running" : call.status,
      name: call.toolName || previous?.name || "tool",
      arguments: call.arguments?.raw || previous?.arguments || "",
      iteration: call.iteration ?? previous?.iteration ?? null,
      turnID: call.turnID ?? previous?.turnID ?? null,
      inputID: call.inputID ?? previous?.inputID ?? null,
      beforeInputID: previous?.beforeInputID ?? liveItemBoundary(current, call.turnID, call.inputID ?? previous?.inputID),
      startedAt: call.time?.started || previous?.startedAt || null,
      endedAt: call.time?.ended || previous?.endedAt || null,
      ok: call.status === "ok" ? true : ["failed", "cancelled"].includes(call.status) ? false : null,
      resultPreview: call.resultPreview ?? previous?.resultPreview ?? null,
      result: call.delegatedTask ? { ok: true, data: call.delegatedTask } : call.result ?? previous?.result ?? null,
    };
  }
  return { liveTools, liveTimelineSequence: sequence };
}

function provisionalSessionTitle(text) {
  const title = String(text || "").trim().replace(/\s+/g, " ").slice(0, 72);
  return title || "New session";
}

function errorMessage(error) {
  if (error instanceof ApiError) return `${error.message}${error.requestID ? ` (${error.requestID})` : ""}`;
  return error?.message || String(error);
}

function parseSlashCommand(text) {
  const trimmed = String(text || "").trim();
  if (trimmed === "?") return { name: "?", args: "" };
  if (!trimmed.startsWith("/") || trimmed.includes("\n")) return null;
  const body = trimmed.slice(1);
  const separator = body.search(/\s/);
  if (separator < 0) return { name: body.toLowerCase(), args: "" };
  return {
    name: body.slice(0, separator).toLowerCase(),
    args: body.slice(separator).trim(),
  };
}

function splitFirstArgument(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return ["", ""];
  const separator = trimmed.search(/\s/);
  if (separator < 0) return [trimmed, ""];
  return [trimmed.slice(0, separator), trimmed.slice(separator).trim()];
}

function slashUsage(controller, usage) {
  controller.notice(`Usage: ${usage}`);
  return { handled: true, clear: false };
}

export const controller = new AppController();
