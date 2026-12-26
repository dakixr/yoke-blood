import { errorMessage } from "../../lib/errors.js";
import { api } from "../../api/client.js";
import { store } from "../../state/store.js";

export class ProcessInspectorState {
  constructor(owner) {
    this.owner = owner;
    this.outputRequests = new Map();
    this.detailRequests = new Map();
    this.abort = new AbortController();
  }

  invalidate() {
    this.abort.abort();
    this.abort = new AbortController();
    this.outputRequests.clear();
    this.detailRequests.clear();
  }

  async load(processID) {
    const owner = this.owner;
    const sessionID = store.getState().ui.selectedSessionID;
    if (store.getState().sessionData[sessionID]?.processDetail?.processID !== processID) this.invalidate();
    const request = owner.nextRequest(sessionID || "", "process:selection");
    const selection = sessionID ? owner.selectedRequest(sessionID, "process") : null;
    if (sessionID && selection !== null) {
      store.setState((state) => {
        const data = state.sessionData[sessionID] || {};
        return {
          ...state,
          ui: { ...state.ui, inspector: { ...state.ui.inspector, processID, runtimeSessionID: null } },
          sessionData: {
            ...state.sessionData,
            [sessionID]: {
              ...data,
              processDetail: data.processDetail?.processID === processID ? data.processDetail : null,
              processDetailError: null,
              inspectorSelections: { ...data.inspectorSelections, process: { processID } },
            },
          },
        };
      });
    }
    try {
      const scope = this.scope(processID, sessionID, true);
      scope.request = request;
      const pending = this.detailRequests.get(processID);
      if (pending) pending.scope.request = request;
      await this.runRefresh(this.detailRequests, processID, scope,
        (job) => this.readDetail(processID, scope, job));
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (!owner.ownsRequest(request) || !owner.ownsSelection(sessionID, "process", selection)) return;
      if (sessionID) owner.setSessionField(sessionID, "processDetailError", errorMessage(error));
      throw error;
    }
  }

  find(processID) {
    for (const [sessionID, data] of Object.entries(store.getState().sessionData)) {
      if (data?.processDetail?.processID === processID) return { sessionID, detail: data.processDetail };
    }
    return null;
  }

  scope(processID, sessionID, allowUnselected = false) {
    const owner = this.owner;
    const signal = this.abort.signal;
    const lifecycleEpoch = owner.lifecycleEpoch();
    const selection = sessionID ? owner.selectedRequest(sessionID, "process") : null;
    const scope = {
      sessionID, signal, request: null,
      owns: () => {
        if (signal.aborted || owner.lifecycleEpoch() !== lifecycleEpoch) return false;
        if (scope.request && !owner.ownsRequest(scope.request)) return false;
        if (selection === null) return allowUnselected;
        if (!owner.ownsSelection(sessionID, "process", selection)) return false;
        const inspector = store.getState().ui.inspector;
        return !inspector?.processID || inspector.processID === processID;
      },
    };
    return scope;
  }

  onEvent(event) {
    if (event.type !== "session.process.updated") return;
    const state = store.getState();
    const sessionID = state.ui.selectedSessionID;
    if (sessionID !== event.sessionID || state.ui.inspector?.mode !== "process") return;
    const processID = state.ui.inspector.processID || state.sessionData[sessionID]?.processDetail?.processID;
    if (!processID || (event.data?.processID && event.data.processID !== processID)) return;
    for (const requests of [this.detailRequests, this.outputRequests]) {
      const job = requests.get(processID);
      if (job?.scope.sessionID === sessionID && job.scope.owns()) job.dirty = true;
    }
  }

  refreshOutput(processID) {
    const located = this.find(processID);
    if (!located) return Promise.resolve();
    const scope = this.scope(processID, located.sessionID);
    return this.runRefresh(this.outputRequests, processID, scope, () => this.readOutput(processID, scope));
  }

  runRefresh(requests, processID, scope, read) {
    const pending = requests.get(processID);
    if (pending) {
      pending.dirty = true;
      return pending.promise;
    }
    const job = { dirty: false, promise: null, scope };
    requests.set(processID, job);
    job.promise = (async () => {
      do {
        if (requests.get(processID) !== job || !scope.owns()) return;
        job.dirty = false;
        if ((await read(job)) === false) return;
      } while (job.dirty);
    })().finally(() => {
      if (requests.get(processID) === job) requests.delete(processID);
    });
    return job.promise;
  }

  async readOutput(processID, scope) {
    const owner = this.owner;
    const { sessionID, signal } = scope;
    let after = store.getState().sessionData[sessionID]?.processDetail?.output?.latestSeq || 0;
    let recovered = false;
    let latest = after;
    while (scope.owns()) {
      let response;
      try { response = await api.processOutput(processID, after, 500, { signal }); }
      catch (error) {
        if (error?.name === "AbortError" || !scope.owns()) return false;
        throw error;
      }
      if (!scope.owns()) return false;
      const current = store.getState().sessionData[sessionID]?.processDetail;
      if (current?.processID !== processID) return false;
      const currentSeq = current.output?.latestSeq || 0;
      latest = Math.max(latest, response.cursor?.next || 0);
      if ((response.cursor?.truncatedBefore || 0) > currentSeq) {
        if (recovered) return false;
        await this.refresh(processID);
        if (!scope.owns()) return false;
        const refreshed = store.getState().sessionData[sessionID]?.processDetail;
        if (refreshed?.processID !== processID) return false;
        after = refreshed.output?.latestSeq || 0;
        if (after <= currentSeq) return false;
        recovered = true;
        if (after >= latest) return;
        continue;
      }
      const chunks = response.data.filter((chunk) => chunk.seq > currentSeq);
      // The server cursor advertises availability, not the end of this limited page.
      const next = chunks.at(-1)?.seq ?? currentSeq;
      if (chunks.length) owner.setSessionField(sessionID, "processDetail", {
        ...current,
        output: {
          ...current.output,
          tail: `${current.output?.tail || ""}${chunks.map((chunk) => chunk.text).join("")}`,
          latestSeq: next,
        },
      });
      if (next >= latest) return;
      if (next <= after) return false;
      after = next;
    }
    return false;
  }

  refresh(processID) {
    const state = store.getState();
    const selected = state.ui.inspector?.mode === "process" && state.ui.inspector.processID === processID;
    const sessionID = selected ? state.ui.selectedSessionID : this.find(processID)?.sessionID;
    if (!sessionID) return Promise.resolve();
    const scope = this.scope(processID, sessionID);
    return this.runRefresh(this.detailRequests, processID, scope,
      (job) => this.readDetail(processID, scope, job));
  }

  async readDetail(processID, scope, job) {
    const owner = this.owner;
    const request = owner.nextRequest(scope.sessionID || "", `process:detail:${processID}`);
    let detail;
    try { detail = await api.process(processID, { signal: scope.signal }); }
    catch (error) {
      if (error?.name === "AbortError" || !scope.owns()) return false;
      throw error;
    }
    if (!owner.ownsRequest(request) || !scope.owns()) return false;
    const sessionID = detail.data.sessionID;
    if (!sessionID || detail.data.processID !== processID || (scope.sessionID && scope.sessionID !== sessionID)) return false;
    // An event received during this GET needs a newer snapshot before publication.
    if (job.dirty) return;
    const current = store.getState().sessionData[sessionID]?.processDetail;
    if (current && current.processID !== processID) return false;
    const output = current?.output && (detail.data.output?.latestSeq || 0) <= (current.output.latestSeq || 0)
      ? current.output : detail.data.output;
    store.setState((state) => {
      const data = state.sessionData[sessionID] || {};
      return {
        ...state,
        sessionData: {
          ...state.sessionData,
          [sessionID]: {
            ...data,
            processDetail: { ...detail.data, output },
            processDetailError: null,
            inspectorSelections: { ...data.inspectorSelections, process: { processID } },
          },
        },
      };
    });
  }
}
