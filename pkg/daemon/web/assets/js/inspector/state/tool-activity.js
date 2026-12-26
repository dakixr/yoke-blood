import { errorMessage } from "../../lib/errors.js";
import { ApiError, api } from "../../api/client.js";
import { store } from "../../state/store.js";

const PAGE_SIZE = 100;

/** Keep one chronological history window independent of detail selection. */
export class ToolActivityState {
  constructor(owner) {
    this.owner = owner;
    this.detailRequests = new Map();
    this.detailAbort = new AbortController();
    this.missingDetails = new Set();
    this.callRevisions = new Map();
    this.snapshotRevisions = new Map();
    this.listRequests = new Map();
  }

  invalidate() {
    this.detailAbort.abort();
    this.detailAbort = new AbortController();
    this.detailRequests.clear();
    this.missingDetails.clear();
  }

  resetRevisions() {
    for (const key of this.listRequests.keys()) {
      const [sessionID, kind] = key.split("\u0000");
      this.owner.nextRequest(sessionID, kind === "list" ? "tool:list" : "tool:older");
    }
    this.invalidate();
    this.callRevisions.clear();
    this.snapshotRevisions.clear();
    this.listRequests.clear();
  }

  async list(sessionID, { replace = false } = {}) {
    const owner = this.owner;
    const request = owner.nextRequest(sessionID, "tool:list");
    const selection = owner.selectedRequest(sessionID, "tool");
    const key = `${sessionID}\u0000list`;
    const capture = { updates: new Map(), priorIDs: new Set((store.getState().sessionData[sessionID]?.toolCalls || []).map((call) => call.id)) };
    this.listRequests.set(key, capture);
    let response;
    try {
      response = await api.toolCalls(sessionID, { order: "latest", limit: PAGE_SIZE, view: "summary" });
    } finally {
      if (this.listRequests.get(key) === capture) this.listRequests.delete(key);
    }
    if (!owner.ownsRequest(request) || !owner.ownsSelection(sessionID, "tool", selection)) return null;
    this.recordSnapshotRevision(sessionID, response.snapshotRevision);
    const mergedResponse = applyListUpdates(response.data, capture, true, response.snapshotRevision);
    store.setState((state) => {
      const data = state.sessionData[sessionID] || {};
      const merged = mergeLatestToolWindow(data.toolCalls, mergedResponse.calls, replace);
      return {
        ...state,
        sessionData: {
          ...state.sessionData,
          [sessionID]: {
            ...data,
            toolCalls: merged.calls,
            toolCallsCursor: merged.keptOlder ? data.toolCallsCursor : response.cursor,
            toolCallsTotal: response.total == null ? merged.calls.length : response.total + mergedResponse.added,
            toolCallsWindowChanged: merged.replacedOlder,
          },
        },
      };
    });
    return mergedResponse.calls;
  }

  async loadOlder(sessionID) {
    const owner = this.owner;
    const cursor = store.getState().sessionData[sessionID]?.toolCallsCursor?.next;
    if (!cursor) return null;
    const request = owner.nextRequest(sessionID, "tool:older");
    const selection = owner.selectedRequest(sessionID, "tool");
    const key = `${sessionID}\u0000older`;
    const capture = { updates: new Map(), priorIDs: new Set() };
    this.listRequests.set(key, capture);
    try {
      const response = await api.toolCalls(sessionID, { order: "latest", limit: PAGE_SIZE, cursor, view: "summary" });
      if (!owner.ownsRequest(request) || !owner.ownsSelection(sessionID, "tool", selection)) return null;
      const current = store.getState().sessionData[sessionID];
      if (current?.toolCallsCursor?.next !== cursor) return null;
      this.recordSnapshotRevision(sessionID, response.snapshotRevision);
      const ids = new Set((current.toolCalls || []).map((call) => call.id));
      const older = applyListUpdates(response.data, capture, false, response.snapshotRevision).calls.filter((call) => !ids.has(call.id));
      store.setState((state) => ({
        ...state,
        sessionData: {
          ...state.sessionData,
          [sessionID]: {
            ...state.sessionData[sessionID],
            toolCalls: [...older, ...(state.sessionData[sessionID]?.toolCalls || [])],
            toolCallsCursor: response.cursor,
            toolCallsTotal: Math.max(response.total || 0, current.toolCallsTotal || 0),
          },
        },
      }));
      return response.data;
    } catch (error) {
      if (!owner.ownsRequest(request) || !owner.ownsSelection(sessionID, "tool", selection)) return null;
      if (error instanceof ApiError && error.code.startsWith("invalid_cursor")) {
        owner.notice("Tool history changed. Showing the latest calls; your selected call is unchanged.");
        return this.list(sessionID, { replace: true });
      }
      throw error;
    } finally {
      if (this.listRequests.get(key) === capture) this.listRequests.delete(key);
    }
  }

  recordSnapshotRevision(sessionID, revision) {
    if (Number.isFinite(revision)) {
      this.snapshotRevisions.set(sessionID, Math.max(this.snapshotRevisions.get(sessionID) ?? -1, revision));
    }
  }

  onEvent(event) {
    const sessionID = event.sessionID;
    const call = event.data?.call;
    const revision = event.data?.callRevision;
    if (!sessionID || !call?.id || !call.summaryOnly || !Number.isFinite(revision)) return;
    const key = `${sessionID}\u0000${call.id}`;
    const previousRevision = store.getState().sessionData[sessionID]?.toolCalls?.find((item) => item.id === call.id)?.callRevision ?? -1;
    if (Math.max(this.callRevisions.get(key) ?? -1, previousRevision) >= revision) return;
    this.callRevisions.set(key, revision);
    for (const suffix of ["list", "older"]) {
      const capture = this.listRequests.get(`${sessionID}\u0000${suffix}`);
      if (capture) {
        const previous = capture.updates.get(call.id);
        capture.updates.set(call.id, { call: { ...call, callRevision: revision }, started: previous?.started || event.type === "session.tool.started" });
      }
    }
    const state = store.getState();
    const data = state.sessionData[sessionID];
    if (!data) return;
    const previous = data.toolCalls?.find((item) => item.id === call.id);
    if (data.toolCalls) {
      const calls = [...data.toolCalls];
      const index = calls.findIndex((item) => item.id === call.id);
      // Other pages prove membership, not the status of retained rows.
      const insertStarted = index < 0 && event.type === "session.tool.started"
        && revision > (this.snapshotRevisions.get(sessionID) ?? -1);
      if (index >= 0) {
        calls[index] = { ...calls[index], ...call, callRevision: revision, sequence: call.sequence ?? calls[index].sequence };
      } else if (insertStarted) {
        const next = calls.findIndex((item) => Number.isFinite(item.runtimeOrder) && item.runtimeOrder > call.runtimeOrder);
        calls.splice(next < 0 ? calls.length : next, 0, { ...call, callRevision: revision });
      }
      store.setState((current) => ({
        ...current,
        sessionData: {
          ...current.sessionData,
          [sessionID]: {
            ...current.sessionData[sessionID], toolCalls: calls,
            toolCallsTotal: (data.toolCallsTotal ?? data.toolCalls.length) + (insertStarted ? 1 : 0),
          },
        },
      }));
    }
    const selected = state.ui.selectedSessionID === sessionID && state.ui.inspector?.mode === "tool"
      && state.ui.inspector.callID === call.id;
    if (!selected) return;
    const detail = data.toolDetail?.id === call.id ? data.toolDetail : null;
    const terminal = !["running", "pending"].includes(call.status)
      && (previous?.status ?? detail?.status) !== call.status;
    const outputChanged = (call.output?.latestSeq || 0) > (previous?.output?.latestSeq ?? detail?.outputCursor?.next ?? 0);
    if (terminal || outputChanged) void this.load(sessionID, call.id, { outputOnly: !terminal, outputTarget: call.output?.latestSeq || 0, force: terminal }).catch(() => {});
  }

  async select(sessionID, callID) {
    const state = store.getState();
    if (state.ui.selectedSessionID !== sessionID || state.ui.inspector?.mode !== "tool") return null;
    if (state.ui.inspector.callID !== callID) this.invalidate();
    store.setState((state) => {
      const data = state.sessionData[sessionID] || {};
      return {
        ...state,
        ui: { ...state.ui, inspector: { ...state.ui.inspector, callID } },
        sessionData: {
          ...state.sessionData,
          [sessionID]: {
            ...data,
            inspectorSelections: { ...data.inspectorSelections, tool: { callID } },
            toolDetail: data.toolDetail?.id === callID ? data.toolDetail : null,
            toolDetailError: null,
            toolDetailUnavailable: null,
          },
        },
      };
    });
    return this.load(sessionID, callID, { retry: true });
  }

  async load(sessionID, callID, { retry = false, outputOnly = false, outputTarget = 0, force = false } = {}) {
    const owner = this.owner;
    const requestKey = `${sessionID}\u0000${callID}`;
    if (retry) this.missingDetails.delete(requestKey);
    else if (this.missingDetails.has(requestKey)) return null;
    const requestOwner = owner.nextRequest(sessionID, "tool:detail");
    const selection = owner.selectedRequest(sessionID, "tool");
    const owns = () => {
      if (!owner.ownsRequest(requestOwner) || !owner.ownsSelection(sessionID, "tool", selection)) return false;
      const { ui } = store.getState();
      return ui.selectedSessionID !== sessionID || ui.inspector?.mode !== "tool"
        || !ui.inspector.callID || ui.inspector.callID === callID;
    };
    let job = this.detailRequests.get(requestKey);
    if (job) {
      if (!outputOnly || force || retry || outputTarget > job.outputTarget) job.dirty = true;
      if (!outputOnly) job.full = true;
      job.outputTarget = Math.max(job.outputTarget, outputTarget);
    } else {
      job = { dirty: false, full: !outputOnly, outputTarget, promise: null };
      this.detailRequests.set(requestKey, job);
      const current = job;
      const signal = this.detailAbort.signal;
      current.promise = (async () => {
        let result = store.getState().sessionData[sessionID]?.toolDetail;
        if (result?.id !== callID) result = null;
        do {
          current.dirty = false;
          const full = current.full || !result;
          current.full = false;
          result = await loadToolDetail(sessionID, callID, result, full, current.outputTarget, () => owner.lifecycleEpoch() === requestOwner.lifecycleEpoch, signal);
        } while (current.dirty && this.detailRequests.get(requestKey) === current);
        return result;
      })().finally(() => {
        if (this.detailRequests.get(requestKey) === current) this.detailRequests.delete(requestKey);
      });
    }
    try {
      const detail = await job.promise;
      if (!owns()) return null;
      owner.setSessionField(sessionID, "toolDetailError", null);
      owner.setSessionField(sessionID, "toolDetailUnavailable", null);
      owner.setSessionField(sessionID, "toolDetail", {
        ...detail,
        sequence: detail.sequence ?? store.getState().sessionData[sessionID]?.toolCalls?.find((call) => call.id === callID)?.sequence ?? null,
      });
      return detail;
    } catch (error) {
      if (error?.name === "AbortError") return null;
      if (!owns()) return null;
      if (error instanceof ApiError && error.status === 404) {
        this.missingDetails.add(requestKey);
        this.detailAbort.abort();
        this.detailAbort = new AbortController();
      }
      owner.setSessionField(sessionID, "toolDetailError", errorMessage(error));
      owner.setSessionField(sessionID, "toolDetailUnavailable", error instanceof ApiError && error.status === 404 ? callID : null);
      throw error;
    }
  }
}

function applyListUpdates(incoming = [], capture, appendStarted, snapshotRevision = null) {
  const calls = [...(incoming || [])];
  let added = 0;
  for (const [id, update] of capture.updates) {
    // A page's total already includes all calls at its atomic snapshot revision.
    if (Number.isFinite(snapshotRevision) && update.call.callRevision <= snapshotRevision) continue;
    const index = calls.findIndex((item) => item.id === id);
    if (index >= 0) {
      if (Number.isFinite(calls[index].callRevision) && calls[index].callRevision >= update.call.callRevision) continue;
      calls[index] = { ...calls[index], ...update.call, sequence: update.call.sequence ?? calls[index].sequence };
    } else if (appendStarted && update.started && !capture.priorIDs.has(id)) {
      const next = calls.findIndex((item) => Number.isFinite(item.runtimeOrder) && item.runtimeOrder > update.call.runtimeOrder);
      calls.splice(next < 0 ? calls.length : next, 0, update.call);
      added += 1;
    }
  }
  return { calls, added };
}

/** Incoming rows already have canonical order. Never fabricate order from IDs. */
export function mergeLatestToolWindow(existing = [], incoming = [], replace = false) {
  existing = existing || [];
  incoming = incoming || [];
  if (replace || !existing.length || !incoming.length) {
    return { calls: incoming, keptOlder: false, replacedOlder: Boolean(existing.length && !incoming.length) };
  }
  const incomingIDs = new Set(incoming.map((call) => call.id));
  const previousByID = new Map(existing.map((call) => [call.id, call]));
  const reordered = incoming.some((call) => {
    const previous = previousByID.get(call.id);
    return previous && Number.isFinite(previous.sequence) && Number.isFinite(call.sequence) && previous.sequence !== call.sequence;
  });
  if (reordered) return { calls: incoming, keptOlder: false, replacedOlder: true };
  const overlapIndex = existing.findIndex((call) => incomingIDs.has(call.id));
  if (overlapIndex < 0) return { calls: incoming, keptOlder: false, replacedOlder: true };
  const older = existing.slice(0, overlapIndex).filter((call) => !incomingIDs.has(call.id));
  if (older.length && Number.isFinite(older.at(-1).sequence) && Number.isFinite(incoming[0]?.sequence)
    && older.at(-1).sequence + 1 !== incoming[0].sequence) {
    return { calls: incoming, keptOlder: false, replacedOlder: true };
  }
  return { calls: [...older, ...incoming], keptOlder: older.length > 0, replacedOlder: false };
}

async function loadToolDetail(sessionID, callID, previous, full, outputTarget, ownsLifecycle, signal) {
  const detail = full ? (await api.toolCall(sessionID, callID, { signal })).data : previous;
  if (!ownsLifecycle() || detail.retention !== "runtime") {
    return { ...detail, outputChunks: [], outputCursor: { next: 0, truncatedBefore: 0 } };
  }
  let chunks = previous?.outputChunks || [];
  let after = previous?.outputCursor?.next || 0;
  let truncatedBefore = previous?.outputCursor?.truncatedBefore || 0;
  const target = Math.max(outputTarget,
    store.getState().sessionData[sessionID]?.toolCalls?.find((call) => call.id === callID)?.output?.latestSeq || 0,
    detail.output?.latestSeq || 0);
  if (!previous || target > after) {
    do {
      const page = await api.toolOutput(sessionID, callID, after, 500, { signal });
      if (!ownsLifecycle()) break;
      truncatedBefore = Math.max(truncatedBefore, page.cursor?.truncatedBefore || 0);
      chunks = chunks.filter((chunk) => chunk.seq > truncatedBefore);
      const received = (page.data || []).filter((chunk) => chunk.seq > after);
      chunks = [...chunks, ...received];
      const next = received.at(-1)?.seq ?? Math.max(after, truncatedBefore);
      if (next <= after) break;
      after = next;
      if (after >= (page.cursor?.next || 0)) break;
    } while (true);
  }
  return { ...detail, outputChunks: chunks, outputCursor: { next: after, truncatedBefore } };
}
