// @ts-check

import { ApiError, api } from "../api/client.js";
import { SseClient } from "../api/sse.js";
import { InspectorStateController } from "../inspector/state/controller.js";
import { backInspector, loadInspectorFile, openInspector } from "../inspector/state/navigation.js";
import { errorMessage } from "../lib/errors.js";
import { restoreImageDrafts } from "../lib/image-references.js";
import { expandPastes } from "../lib/pastes.js";
import { currentRoute, draftPath, navigate, sessionPath } from "../router/router.js";
import { BackgroundReads } from "./background-reads.js";
import { CompletionSound } from "./completion-sound.js";
import { DelegationController } from "./delegation.js";
import { BrowserLifecycle } from "./lifecycle.js";
import { readDone, readDrafts, readReviewed, readToken, writeDone, writeReviewed, writeToken } from "./local-state.js";
import { eventInvalidatesMessages, liveEventCoalesceKey, reconcileMessageSnapshot } from "./message-snapshot.js";
import { installSessionLists, installSessionSummary, mergeServerSessionSummary, optimisticSessionPatch } from "./optimistic-projections.js";
import { DEFAULT_PREFERENCES, normalizePreferences, writePreferences } from "./preferences.js";
import { installActiveSnapshot, mergeSessionSummary, reducePublicEvent } from "./reducer.js";
import { adjacentSidebarSessionID, sessionAfterSettling, sidebarSessionGroups } from "./session-order.js";
import { patchSession } from "./session/metadata.js";
import { store } from "./store.js";
import { WorkspaceController } from "./workspace/controller.js";
import { Drafts } from "./drafts.js";
import { QueueEdits } from "./queue.js";
import { HumanRequests } from "./human-requests.js";
import { ModelSelection } from "./selection.js";
import { SessionTools } from "./session-tools.js";
import { Submissions } from "./submissions.js";
import { Conversation } from "./conversation.js";

const MESSAGE_REFRESH_MS = 180;
const SUMMARY_REFRESH_MS = 250;

export class AppController {
  constructor() {
    this.drafts = new Drafts(this);
    this.queue = new QueueEdits(this);
    this.requests = new HumanRequests(this);
    this.selection = new ModelSelection(this);
    this.tools = new SessionTools(this);
    this.submissions = new Submissions(this);
    this.conversation = new Conversation(this);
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
    this.optimisticSessionGeneration = new Map();
    this.titleMutationGeneration = new Map();
    this.titleRequests = new Map();
    this.sessionMutationChains = new Map();
    this.sessionPendingMutations = new Map();
    this.deferredResync = null;
    this.searchGeneration = 0;
    this.bootstrapExtras = null;
    this.pendingLiveEvents = new Map();
    this.locationReads = new BackgroundReads();
    this.liveFrame = null;
    this.routeHandler = () => void this.applyRoute();
    this.visibilityHandler = () => this.onVisibilityChange();
    this.inspectorState = new InspectorStateController({
      lifecycleEpoch: () => this.lifecycleEpoch,
      refreshMessages: (sessionID) => this.conversation.refresh(sessionID, { reset: true }),
      notice: (message) => this.notice(message),
    });
    this.treeServerRevisions = this.inspectorState.treeServerRevisions;
    this.treePendingLabels = this.inspectorState.treePendingLabels;
    this.lifecycle = new BrowserLifecycle(this);
    this.refreshTimers = this.lifecycle.scheduler.timers;
    this.refreshTimerTasks = this.lifecycle.scheduler.tasks;
    this.workspace = new WorkspaceController(this);
    this.delegation = new DelegationController(this);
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
    if (token) {
      api.setToken(token);
      writeToken(token);
    }
    store.setState((state) => ({
      ...state,
      connection: { ...state.connection, status: "connecting", error: null, current: false },
      auth: { ...state.auth, token: token || null },
    }));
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
    // The conversation on screen is the slowest thing to wait for, so its first page is read now.
    const route = currentRoute();
    if (route.name === "session" && !store.getState().sessionData[route.sessionID]?.loaded) this.conversation.prefetchMessages(route.sessionID);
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
            this.queue.serverRevisions),
          capabilities: capabilities.data,
          auth: { ...state.auth, required: false },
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
        store.setState((state) => ({
          ...state,
          auth: { required: true, token: null },
          connection: { ...state.connection, status: "auth", error: null, current: false },
        }));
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
        } else this.report(error);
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
      if (id) this.conversation.scheduleReconcile(id);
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
          this.submissions.generation.set(event.sessionID, (this.submissions.generation.get(event.sessionID) || 0) + 1);
        }
        if (event.type.startsWith("session.permission.") &&
          (event.data?.id || event.data?.requestID)) {
          const key = `${event.type.split(".")[1]}:${event.data.id || event.data.requestID}`;
          for (const read of this.requests.reads) {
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
    this.conversation.prefetch.drop(id);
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
      this.schedule(`queue:${id}`, SUMMARY_REFRESH_MS, () => this.queue.refresh(id));
      this.schedule(`summary:${id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(id));
    }
    if ((event.type === "session.prompt.settled" || event.type === "session.interrupted" || event.type === "session.runtime.failed" ||
      (event.type === "session.active.changed" && ["idle", "error"].includes(event.data?.state))) &&
      Object.keys(store.getState().sessionData[id]?.pendingSubmissions || {}).length) {
      this.schedule(`pending-submissions:${id}`, SUMMARY_REFRESH_MS, () => this.submissions.recover(id));
    }
    if (event.type === "session.message.updated" && event.durable) {
      this.schedule(`summary:${id}`, SUMMARY_REFRESH_MS, () => this.refreshSessionSummary(id));
    }
    if (event.type === "session.active.changed" && event.data?.state === "running") {
      if (!this.streamIsHealthy() && store.getState().ui.selectedSessionID === id) {
        this.schedule(`live-tools:${id}`, 100, () => this.conversation.refreshLiveTools(id));
      }
      this.conversation.scheduleReconcile(id);
    }
    if (event.data?.call && event.type.startsWith("session.tool.")) {
      this.inspectorState.toolActivity.onEvent?.(event);
    } else if (event.type === "session.tool.started" || event.type === "session.tool.ended") {
      if (!event.data?.tool_call_id && !event.data?.toolCallID && store.getState().ui.selectedSessionID === id) {
        this.schedule(`live-tools:${id}`, 80, () => this.conversation.refreshLiveTools(id));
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
      this.conversation.scheduleRefresh(id, event.type === "session.message.updated" ? 0 : MESSAGE_REFRESH_MS);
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
    if (event.type.startsWith("session.permission.") &&
      !(event.data?.id || event.data?.requestID)) {
      this.schedule(`human:${id}`, 80, () => this.requests.refresh(id));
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
      this.schedule(`skills:${id}`, 120, () => this.tools.refreshSkills(id));
    }
    if (event.type === "session.tool.config.changed") {
      this.schedule(`tools:${id}`, 120, () => this.tools.refreshTools(id));
    }
    if (event.type === "session.mcp.updated") {
      this.schedule(`mcp:${id}`, 120, () => this.tools.refreshMcp(id));
    }
  }

  schedule(key, delay, task) {
    this.lifecycle.scheduler.schedule(key, delay, task);
  }

  throttle(key, delay, task) {
    this.lifecycle.scheduler.throttle(key, delay, task);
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
    if (this.conversation.hiddenChanges.has(id)) this.conversation.scheduleRefresh(id, MESSAGE_REFRESH_MS);
    if (store.getState().active[id]?.state === "running") {
      this.schedule(`live-tools:${id}`, 100, () => this.conversation.refreshLiveTools(id));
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
        this.conversation.load(selected, { force: true, preserveHistory: true }),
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
        await this.conversation.catchUp(id);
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
            this.queue.refresh(id),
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
        this.queue.serverRevisions,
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
      for (const [sessionID, selection] of this.selection.pending) {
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
          this.queue.serverRevisions,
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
      const selection = this.selection.pending.get(sessionID);
      if (selection) summary = { ...summary, selection };
      summary = mergeServerSessionSummary(
        state.sessions[sessionID],
        summary,
        this.queue.serverRevisions,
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
          this.queue.serverRevisions,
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
      await this.conversation.load(route.sessionID);
      return;
    }
    if (route.name === "new") {
      const id = route.draftID || this.drafts.create({ navigate: false });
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
        await this.conversation.load(first);
      } else {
        const id = this.drafts.create({ navigate: false });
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
        this.conversation.anchors.delete(previousID);
        const root = `/api/v1/session/${encodeURIComponent(previousID)}`;
        api.reads.cancel((path) => path === root || path.startsWith(`${root}?`) || path.startsWith(`${root}/`));
        this.conversation.generation.set(previousID, (this.conversation.generation.get(previousID) || 0) + 1);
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
      this.schedule(`live-tools:${sessionID}`, 100, () => this.conversation.refreshLiveTools(sessionID));
    }
    if (store.getState().active[sessionID]?.state === "running") this.conversation.scheduleReconcile(sessionID);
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
      if (state.active[id]?.state === "running") this.conversation.scheduleReconcile(id);
      await Promise.allSettled([
        this.requests.refresh(id),
        this.refreshProcesses(id),
        this.conversation.refreshLiveTools(id),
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

  setSessionField(sessionID, key, value) {
    store.setState((state) => ({
      ...state,
      sessionData: { ...state.sessionData, [sessionID]: { ...state.sessionData[sessionID], [key]: value } },
    }));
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
    void this.interrupt(target.sessionID, target.executionID).catch(this.report);
    return true;
  }

  /** Runs a command for the user. The model reads its output with the next prompt. */
  async runShell(sessionID, command) {
    this.workspace.require(sessionID);
    await api.shell(sessionID, expandPastes(command));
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
    if (data.hasNewerMessages && !entryID) void this.conversation.loadLatest(sessionID).then(show, this.report);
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

  async patchSession(sessionID, patch) {
    const before = store.getState();
    const next = patch.archived ? sessionAfterSettling(before, sessionID) : null;
    if (!next) return patchSession(this, sessionID, patch);
    const shown = before.ui.selectedSessionID;
    const settling = patchSession(this, sessionID, patch);
    this.selectSession(next);
    try {
      return await settling;
    } catch (error) {
      if (store.getState().ui.selectedSessionID === next) this.selectSession(shown);
      throw error;
    }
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
      await this.conversation.load(response.data.id, { force: true });
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      void this.refreshSessionLists().catch(() => {});
    } catch (error) {
      if (!this.ownsLifecycle(lifecycleEpoch)) return null;
      this.clearNotice();
      throw error;
    }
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
    this.conversation.prefetchSession(adjacentSidebarSessionID(store.getState(), delta));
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

  /** Tells the user about a failure. Bound, so it can be handed to `catch`. */
  report = (error) => this.notice(errorMessage(error));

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

export const controller = new AppController();
