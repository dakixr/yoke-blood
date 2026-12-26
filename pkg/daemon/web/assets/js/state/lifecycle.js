// @ts-check

import { ApiError, api } from "../api/client.js";
import { store } from "./store.js";
import { transitionInput } from "./input-lifecycle.js";

export class BrowserLifecycle {
  constructor(controller) {
    this.controller = controller;
    this.epoch = 0;
    this.scheduler = new OwnedScheduler(this);
  }

  owns(epoch) {
    return this.epoch === epoch;
  }

  retire({ stopStream = false } = {}) {
    const controller = this.controller;
    this.epoch += 1;
    if (stopStream) controller.sse?.stop();
    if (stopStream) controller.sse = null;
    if (stopStream) controller.onStreamState?.("disconnected", null);
    controller.bootstrapping = false;
    controller.resyncing = false;
    controller.bootstrapEpoch = null;
    controller.resyncEpoch = null;
    controller.broadResyncPending = false;
    controller.broadResyncSilent = true;
    controller.bufferEvents = false;
    controller.eventBuffer = [];
    this.scheduler.cancel();
    api.reads.cancel();
    store.setState((state) => ({
      ...state,
      sessionData: Object.fromEntries(Object.entries(state.sessionData).map(([id, data]) => [
        id, {
          ...data,
          loading: false,
          loadingOlder: false,
          ...(data.pendingSubmissions ? { pendingSubmissions: Object.fromEntries(
            Object.entries(data.pendingSubmissions).map(([inputID, item]) => [inputID,
              item.status === "sending" ? transitionInput(item, { status: "checking" }) : item]),
          ) } : {}),
        },
      ])),
    }));
    if (controller.liveFrame !== null) cancelAnimationFrame(controller.liveFrame);
    controller.liveFrame = null;
    controller.pendingLiveEvents.clear();
    controller.liveReconcileRunning.clear();
    controller.lastMessageRecovery.clear();
    controller.humanInputReads.clear();
    controller.scopeRecoveryPending = false;
    controller.scopeRecoveryReady = false;
    controller.deferredResync = null;
    for (const map of mutationOwnershipMaps(controller)) map.clear();
    controller.inspectorState.invalidateLifecycle();
    controller.delegation.invalidateLifecycle();
  }
}

class OwnedScheduler {
  constructor(lifecycle) {
    this.lifecycle = lifecycle;
    this.timers = new Map();
    this.tasks = new Set();
    this.running = new Map();
    this.dirty = new Map();
  }

  schedule(key, delay, task) {
    if (this.running.has(key)) {
      // Events received during a read need a fresh snapshot after it completes.
      this.dirty.set(key, { delay, task });
      return;
    }
    clearTimeout(this.timers.get(key));
    this.arm(key, delay, task);
  }

  throttle(key, delay, task) {
    if (this.running.has(key)) {
      this.dirty.set(key, { delay, task });
    } else if (!this.timers.has(key)) this.arm(key, delay, task);
  }

  cancel() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.running.clear();
    this.dirty.clear();
  }

  arm(key, delay, task) {
    const epoch = this.lifecycle.epoch;
    const timer = setTimeout(async () => {
      this.timers.delete(key);
      if (!this.lifecycle.owns(epoch)) return;
      const running = Promise.resolve().then(() => this.run(task, epoch));
      this.running.set(key, running);
      this.tasks.add(running);
      try { await running; } finally {
        this.tasks.delete(running);
        if (this.running.get(key) === running) {
          this.running.delete(key);
          const next = this.dirty.get(key);
          this.dirty.delete(key);
          if (next && this.lifecycle.owns(epoch)) this.arm(key, next.delay, next.task);
        }
      }
    }, delay);
    this.timers.set(key, timer);
  }

  async run(task, epoch) {
    if (!this.lifecycle.owns(epoch)) return;
    try {
      await task();
    } catch (error) {
      if (this.lifecycle.owns(epoch) && error?.name !== "AbortError") {
        this.lifecycle.controller.notice(errorMessage(error));
      }
    }
  }
}

function mutationOwnershipMaps(controller) {
  return [
    controller.messageRefreshGeneration,
    controller.promptSnapshotGeneration,
    controller.liveToolRefreshGeneration,
    controller.optimisticSessionGeneration,
    controller.titleMutationGeneration,
    controller.titleRequests,
    controller.sessionMutationChains,
    controller.sessionPendingMutations,
    controller.queueMutationChains,
    controller.queueServerRevisions,
    controller.queueMutationGeneration,
    controller.queuePendingMutations,
    controller.humanInputGeneration,
    controller.selectionGeneration,
    controller.selectionMutationChains,
    controller.pendingSelections,
    controller.toolMutationChains,
    controller.toolMutationGeneration,
    controller.mcpMutationChains,
    controller.mcpMutationGeneration,
  ];
}

function errorMessage(error) {
  if (error instanceof ApiError) {
    return `${error.message}${error.requestID ? ` (${error.requestID})` : ""}`;
  }
  return error?.message || String(error);
}
