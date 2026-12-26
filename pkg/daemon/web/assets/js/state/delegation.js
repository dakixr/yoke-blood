import { errorMessage } from "../lib/errors.js";
import { api } from "../api/client.js";
import { childTaskIndex, firstTitle } from "../session/delegation-logic.js";
import { store } from "./store.js";
import { sidebarSessionGroups } from "./session-order.js";

export class DelegationController {
  constructor(controller) {
    this.controller = controller;
    this.generations = new Map();
    this.visibleLoads = new Set();
    this.requests = new Map();
    this.seenMailboxNotices = new Set();
    // Do not reuse a revision after retirement: reset and recovery can render together.
    this.snapshotRevision = 0;
  }

  invalidateLifecycle() {
    for (const job of this.requests.values()) job.abort?.abort();
    this.generations.clear();
    this.visibleLoads.clear();
    this.requests.clear();
    store.setState((state) => ({ ...state, delegation: {} }));
  }

  refresh(sessionID, { compact = false } = {}) {
    const pending = this.requests.get(sessionID);
    if (pending) {
      pending.dirty = true;
      pending.full ||= !compact;
      return pending.promise;
    }
    const job = { dirty: false, full: !compact, updates: new Map(), promise: null };
    this.requests.set(sessionID, job);
    job.promise = (async () => {
      do {
        job.dirty = false;
        const full = job.full && !store.getState().connection.deltaUpdates;
        job.full = false;
        job.updates.clear();
        job.abort = new AbortController();
        await this.read(sessionID, { compact: !full, updates: job.updates, signal: job.abort.signal });
      } while (job.dirty && this.requests.get(sessionID) === job);
    })().finally(() => {
      if (this.requests.get(sessionID) === job) this.requests.delete(sessionID);
    });
    return job.promise;
  }

  async read(sessionID, { compact = false, updates = new Map(), signal } = {}) {
    const epoch = this.controller.lifecycleEpoch;
    const generation = (this.generations.get(sessionID) || 0) + 1;
    this.generations.set(sessionID, generation);
    const owns = () => this.controller.ownsLifecycle(epoch) && this.generations.get(sessionID) === generation;
    this.patch(sessionID, { loading: true, error: null });
    try {
      const response = await api.tasks(sessionID, 50, { ...(compact ? { view: "compact" } : {}), signal });
      if (!owns()) return;
      if (compact && !store.getState().connection.deltaUpdates && store.getState().ui.selectedSessionID === sessionID) {
        this.refresh(sessionID);
        return;
      }
      if (!Array.isArray(response?.data?.tasks) || !("parent" in response.data)) throw new Error("Invalid task list response.");
      if (response.data.activeTasks !== undefined && !Array.isArray(response.data.activeTasks)) throw new Error("Invalid active task list response.");
      let snapshot = response.data;
      for (const task of updates.values()) snapshot = mergeTaskDelta(snapshot, task, sessionID);
      this.patch(sessionID, { ...snapshot, loaded: true, compact, loading: false, error: null, snapshotRevision: ++this.snapshotRevision });
    } catch (error) {
      if (error?.name === "AbortError") {
        if (owns()) this.patch(sessionID, { loading: false });
        return false;
      }
      if (owns()) this.patch(sessionID, { loading: false, error: errorMessage(error) });
    }
  }

  async loadVisible({ force = false } = {}) {
    const epoch = this.controller.lifecycleEpoch;
    const state = store.getState();
    const groups = sidebarSessionGroups(state);
    const visible = groups.search ?? [...groups.pinned, ...groups.inbox,
      ...(state.ui.sidebarSettledOpen ? groups.archived : [])];
    const ids = [...new Set(visible)].filter((id) => !this.visibleLoads.has(id) && (force || !state.delegation[id]?.loaded));
    if (!ids.length) return;
    for (const id of ids) this.visibleLoads.add(id);
    const generations = new Map(ids.map((id) => [id, this.generations.get(id)]));
    try {
      const { data } = await api.runningTasks();
      if (!this.controller.ownsLifecycle(epoch)) return;
      const running = new Map();
      for (const task of data.tasks) running.set(task.parentSessionID, [...(running.get(task.parentSessionID) || []), task]);
      // One update for the whole list. A session read or changed meanwhile has newer news.
      store.setState((current) => {
        const delegation = { ...current.delegation };
        for (const id of ids) {
          if (id === current.ui.selectedSessionID || this.generations.get(id) !== generations.get(id)) continue;
          const known = delegation[id];
          const activeTasks = running.get(id) || (known?.activeTasks?.length === 0 ? known.activeTasks : []);
          delegation[id] = { ...known, activeTasks, loaded: true, compact: true, loading: false, error: null };
        }
        return { ...current, delegation };
      });
      if (force && ids.includes(state.ui.selectedSessionID)) await this.refresh(state.ui.selectedSessionID);
    } catch (error) {
      if (this.controller.ownsLifecycle(epoch)) this.controller.report(error);
    } finally {
      if (this.controller.ownsLifecycle(epoch)) for (const id of ids) this.visibleLoads.delete(id);
    }
  }

  onEvent(event) {
    const id = event.sessionID;
    if (!id) return;
    if (event.type === "session.mailbox.updated") {
      const { kind, messageID, sourceSessionID, sourceSessionTitle, targetSessionTitle } = event.data || {};
      if (kind === "message" && typeof messageID === "string" && messageID &&
          typeof sourceSessionID === "string" && sourceSessionID && !this.seenMailboxNotices.has(messageID)) {
        this.seenMailboxNotices.add(messageID);
        const state = store.getState();
        const source = firstTitle(sourceSessionTitle, state.sessions[sourceSessionID]?.title) || "an untitled session";
        const target = firstTitle(targetSessionTitle, state.sessions[id]?.title) || "an untitled session";
        const recipient = state.ui.selectedSessionID === id ? "" : ` (to ${target})`;
        this.controller.notice(`Message from ${source}${recipient}`);
      }
      return;
    }
    const task = event.data?.task;
    if (event.type === "session.task.updated" && task?.taskID && task.parentSessionID && task.childSessionID) {
      const state = store.getState();
      const ids = new Set([task.parentSessionID, task.childSessionID]);
      for (const sessionID of ids) {
        const previous = state.delegation[sessionID] || {};
        const known = [...(previous.tasks || []), ...(previous.activeTasks || []), previous.parent]
          .find((item) => item?.taskID === task.taskID);
        this.requests.get(sessionID)?.updates.set(task.taskID, task);
        this.patch(sessionID, {
          ...mergeTaskDelta(previous, task, sessionID),
          delta: { task, previousStatus: known?.status ?? event.data.previousStatus, created: event.data.created === true },
        });
      }
      return;
    }
    const taskEvent = event.type.startsWith("session.task.");
    const relatedEvent = ["session.created", "session.active.changed", "session.tool.ended", "session.interrupted", "session.runtime.failed"].includes(event.type) || event.type.startsWith("session.question.");
    if (!taskEvent && !relatedEvent) return;
    if (!taskEvent && stateIsEventDriven()) return;
    if (event.type === "session.tool.ended") {
      const name = event.data?.tool_name || event.data?.toolName;
      if (name && !["delegate_task", "task_status", "task_cancel", "task_question", "thread_send", "session_create"].includes(String(name).split(/[.:/]/).at(-1))) return;
    }
    const state = store.getState();
    const parentID = event.data?.parentSessionID || childTaskIndex(state.delegation, state.sessions)[id]?.parentSessionID;
    const affected = new Set([id, parentID, event.data?.childSessionID].filter(Boolean));
    const groups = sidebarSessionGroups(state);
    const visible = new Set(groups.search ?? [...groups.pinned, ...groups.inbox,
      ...(state.ui.sidebarSettledOpen ? groups.archived : [])]);
    if (state.ui.selectedSessionID) visible.add(state.ui.selectedSessionID);
    for (const sessionID of affected) {
      if (!taskEvent && sessionID !== state.ui.selectedSessionID && !state.delegation[sessionID]) continue;
      // Invalidate in-flight snapshots before the debounced event refresh starts.
      this.generations.set(sessionID, (this.generations.get(sessionID) || 0) + 1);
      if (visible.has(sessionID)) {
        this.controller.schedule(`tasks:${sessionID}`, 120, () => this.refresh(sessionID, {
          compact: sessionID !== store.getState().ui.selectedSessionID,
        }));
      } else if (state.delegation[sessionID]) {
        this.patch(sessionID, { loaded: false, loading: false });
      }
    }
  }

  patch(sessionID, patch) {
    store.setState((state) => ({
      ...state,
      delegation: { ...state.delegation, [sessionID]: { ...state.delegation[sessionID], ...patch } },
    }));
  }
}

function stateIsEventDriven() {
  const connection = store.getState().connection;
  return connection.streamHealthy === true && connection.deltaUpdates === true;
}

export function mergeTaskDelta(entry, task, sessionID) {
  if (task.childSessionID === sessionID) {
    if (entry.parent && entry.parent.taskID !== task.taskID && String(entry.parent.startedAt) >= String(task.startedAt)) return entry;
    return { ...entry, parent: { ...entry.parent, ...task } };
  }
  if (task.parentSessionID !== sessionID) return entry;
  const existing = entry.tasks || [];
  const known = existing.some((item) => item.taskID === task.taskID);
  const tasks = known ? existing.map((item) => item.taskID === task.taskID ? { ...item, ...task } : item)
    : [task, ...existing].slice(0, 50);
  const active = (entry.activeTasks || existing.filter((item) => ["queued", "running", "waiting"].includes(item.status)))
    .filter((item) => item.taskID !== task.taskID);
  if (["queued", "running", "waiting"].includes(task.status)) active.unshift(task);
  return { ...entry, tasks, activeTasks: active };
}
