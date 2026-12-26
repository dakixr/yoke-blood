// @ts-check

import { randomUUID } from "../lib/id.js";
import { ReadQueue } from "./reads.js";

export class ApiError extends Error {
  constructor(status, code, message, details = null, requestID = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestID = requestID;
  }
}

function queryString(params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  const rendered = query.toString();
  return rendered ? `?${rendered}` : "";
}

export class ByokeApi {
  constructor() {
    this.token = null;
    this.reads = new ReadQueue();
    this.conditionalResponses = new Map();
  }

  setToken(token) {
    if (this.token !== (token || null)) this.conditionalResponses.clear();
    this.token = token || null;
  }

  headers(extra = {}) {
    const headers = { "X-Request-ID": randomUUID(), ...extra };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  async request(path, options = {}) {
    if ((options.method || "GET").toUpperCase() === "GET") {
      return this.reads.run(path, (signal) => this.fetchResponse(path, { ...options, signal }), options);
    }
    return this.fetchResponse(path, options);
  }

  async fetchResponse(path, options) {
    const reportError = this.captureError?.(path);
    const cached = options.conditional ? this.conditionalResponses.get(path) : null;
    const token = this.token;
    const { conditional, responseType, ...fetchOptions } = options;
    // Our own order of reads, not a browser hint.
    delete fetchOptions.priority;
    const response = await fetch(path, {
      ...fetchOptions,
      headers: this.headers({ ...options.headers, ...(cached ? { "If-None-Match": cached.etag } : {}) }),
    });
    if (response.status === 304 && cached) return cached.body;
    if (!response.ok) {
      let payload = null;
      try { payload = await response.json(); } catch { /* response may be plain text */ }
      const error = payload?.error || {};
      const failure = new ApiError(
        response.status,
        error.code || "http_error",
        error.message || `${response.status} ${response.statusText}`,
        error.details || null,
        error.requestID || response.headers.get("x-request-id"),
      );
      reportError?.(failure);
      throw failure;
    }
    if (response.status === 204) return null;
    if (responseType === "blob") return response.blob();
    const type = response.headers.get("content-type") || "";
    const body = type.includes("application/json") ? await response.json() : await response.text();
    if (conditional && token === this.token) {
      const etag = response.headers.get("etag");
      this.conditionalResponses.delete(path);
      if (etag) {
        this.conditionalResponses.set(path, { etag, body });
        if (this.conditionalResponses.size > 50) this.conditionalResponses.delete(this.conditionalResponses.keys().next().value);
      }
    }
    return body;
  }

  json(path, method, body) {
    return this.request(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  capabilities() { return this.request("/api/v1/capabilities"); }
  fileReference(path, directory, options = {}) {
    return this.request(`/api/v1/fs/reference${queryString({ path, directory })}`, options);
  }
  openFileReference(path) { return this.json("/api/v1/fs/open", "POST", { path }); }
  globalSettings() { return this.request("/api/v1/settings/global"); }
  saveGlobalSettings(revision, config) {
    return this.json("/api/v1/settings/global", "PUT", { revision, config });
  }
  commands() { return this.request("/api/v1/command"); }
  activeSessions() { return this.request("/api/v1/session/active"); }
  recentLocations() { return this.request("/api/v1/location/recent"); }
  resolveLocation(directory) {
    return this.request(`/api/v1/location${queryString({ directory })}`, { priority: "low" });
  }
  // The palette filters the typed leaf locally, so a listing must not be
  // truncated before the entry the user is typing toward.
  browseLocations(path, limit = 500) {
    return this.request(`/api/v1/location/browse${queryString({ path, limit })}`);
  }
  providers(directory) {
    return this.request(`/api/v1/provider${queryString({ directory })}`);
  }
  models({ directory, provider, search } = {}) {
    return this.request(`/api/v1/model${queryString({ directory, provider, search })}`);
  }
  listSessions({ directory, search, pinned, archived, limit = 50, order = "updatedDesc", cursor } = {}) {
    return this.request(`/api/v1/session${queryString({ directory, search, pinned, archived, limit, order, cursor, delegates: false })}`);
  }
  getSession(id, options = {}) { return this.request(`/api/v1/session/${encodeURIComponent(id)}`, options); }
  setCold(id, enabled) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/cold`, "PATCH", { enabled }); }
  createSession(body) { return this.json("/api/v1/session", "POST", body); }
  patchSession(id, body) { return this.json(`/api/v1/session/${encodeURIComponent(id)}`, "PATCH", body); }
  regenerateTitle(id) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/title/regenerate`, "POST", {}); }
  forkSession(id, body = {}) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/fork`, "POST", body); }
  relocateSession(id, directory, expectedDirectory) {
    return this.json(`/api/v1/session/${encodeURIComponent(id)}/relocate`, "POST", { directory, expectedDirectory });
  }
  selectModel(id, body) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/selection`, "POST", body); }
  compact(id) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/compact`, "POST", { reason: "manual" }); }
  messages(id, { limit = 100, order = "desc", cursor } = {}, options = {}) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/message${queryString({ limit, order, cursor, branch: "active" })}`, options);
  }
  context(id, { includeSystem = false, includeToolResults = true, limit = 100, maxChars = 500000 } = {}) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/context${queryString({ includeSystem, includeToolResults, limit, maxChars })}`);
  }
  history(id, after = 0, limit = 200) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/history${queryString({ after, limit })}`);
  }
  admitPrompt(id, body) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/prompt`, "POST", body); }
  inputStatus(id, inputID) { return this.request(`/api/v1/session/${encodeURIComponent(id)}/input/${encodeURIComponent(inputID)}`); }
  delegateTask(id, body) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/task`, "POST", body); }
  tasks(id, limit = 50, options = {}) {
    const { view, ...readOptions } = options;
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/task${queryString({ limit, view: view || "full" })}`, { priority: "low", ...readOptions });
  }
  panelTasks(id, { status = "active", cursor, limit = 10 } = {}, options = {}) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/task${queryString({ view: "panel", status, cursor, limit })}`, options);
  }
  task(id, taskID, { acknowledge = false } = {}) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/task/${encodeURIComponent(taskID)}${queryString({ acknowledge })}`);
  }
  cancelTask(id, taskID, body = {}) {
    return this.json(`/api/v1/session/${encodeURIComponent(id)}/task/${encodeURIComponent(taskID)}/cancel`, "POST", body);
  }
  sendMessage(id, body) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/message`, "POST", body); }
  interrupt(id, executionID) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/interrupt`, "POST", { executionID }); }
  queue(id, { view } = {}) { return this.request(`/api/v1/session/${encodeURIComponent(id)}/queue${queryString({ view })}`); }
  patchQueue(id, body) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/queue`, "PATCH", body); }
  resumeQueue(id) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/queue/resume`, "POST", {}); }
  recoverQueue(id, holdID) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/recovery`, "POST", { id: holdID }); }
  tree(id, { limit = 200, cursor } = {}) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/tree${queryString({ limit, cursor })}`);
  }
  treePreview(id, targetID) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/tree/navigation-preview${queryString({ targetID, includeAbandoned: true })}`);
  }
  navigateTree(id, body) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/tree/navigate`, "POST", body); }
  patchTreeEntry(id, entryID, body) {
    return this.json(`/api/v1/session/${encodeURIComponent(id)}/tree/${encodeURIComponent(entryID)}`, "PATCH", body);
  }
  permissions(id) { return this.request(`/api/v1/session/${encodeURIComponent(id)}/permission`); }
  replyPermission(id, requestID, body) {
    return this.json(`/api/v1/session/${encodeURIComponent(id)}/permission/${encodeURIComponent(requestID)}/reply`, "POST", body);
  }
  questions(id) { return this.request(`/api/v1/session/${encodeURIComponent(id)}/question`); }
  replyQuestion(id, requestID, answers) {
    return this.json(`/api/v1/session/${encodeURIComponent(id)}/question/${encodeURIComponent(requestID)}/reply`, "POST", { answers });
  }
  rejectQuestion(id, requestID) {
    return this.json(`/api/v1/session/${encodeURIComponent(id)}/question/${encodeURIComponent(requestID)}/reject`, "POST", {});
  }
  async upload(file, sessionID = null) {
    const form = new FormData();
    form.append("file", file, file.name);
    return this.request(`/api/v1/upload${queryString({ sessionID, purpose: "promptAttachment" })}`, {
      method: "POST",
      body: form,
    });
  }
  tools({ directory, sessionID } = {}) {
    return this.request(`/api/v1/tool${queryString({ directory, sessionID })}`);
  }
  patchTools(id, body) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/tool`, "PATCH", body); }
  skills({ directory, search } = {}, options = {}) {
    return this.request(`/api/v1/skill${queryString({ directory, search })}`, options);
  }
  sessionSkills(id) { return this.request(`/api/v1/session/${encodeURIComponent(id)}/skill`); }
  activateSkill(id, name, prompt = null) {
    return this.json(`/api/v1/session/${encodeURIComponent(id)}/skill/${encodeURIComponent(name)}/activate`, "POST", { prompt });
  }
  mcp({ directory, includeTools = false } = {}) {
    return this.request(`/api/v1/mcp${queryString({ directory, includeTools })}`);
  }
  sessionMcp(id, includeTools = true) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/mcp${queryString({ includeTools })}`);
  }
  patchMcp(id, server, body) {
    return this.json(`/api/v1/session/${encodeURIComponent(id)}/mcp/${encodeURIComponent(server)}`, "PATCH", body);
  }
  toolCalls(id, { status, turnID, limit = 100, cursor, order, view } = {}, options = {}) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/tool-call${queryString({ status, turnID, limit, cursor, order, view })}`, { priority: turnID ? "low" : "high", conditional: true, ...options });
  }
  toolCall(id, callID, options = {}) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/tool-call/${encodeURIComponent(callID)}`, options);
  }
  toolOutput(id, callID, afterSeq = 0, limit = 200, options = {}) {
    return this.request(`/api/v1/session/${encodeURIComponent(id)}/tool-call/${encodeURIComponent(callID)}/output${queryString({ afterSeq, limit })}`, options);
  }
  processes({ sessionID, status, limit = 100 } = {}) {
    return this.request(`/api/v1/process${queryString({ sessionID, status, limit })}`);
  }
  process(id, options = {}) { return this.request(`/api/v1/process/${encodeURIComponent(id)}`, options); }
  processOutput(id, afterSeq = 0, limit = 200, options = {}) {
    return this.request(`/api/v1/process/${encodeURIComponent(id)}/output${queryString({ afterSeq, limit })}`, options);
  }
  processStdin(id, text) { return this.json(`/api/v1/process/${encodeURIComponent(id)}/stdin`, "POST", { text }); }
  processSignal(id, signal) { return this.json(`/api/v1/process/${encodeURIComponent(id)}/signal`, "POST", { signal }); }
  runningTasks() { return this.request("/api/v1/task/running"); }
  fsList(directory, path = null) {
    return this.request(`/api/v1/fs/list${queryString({ directory, path })}`);
  }
  fsFind(directory, query, type = "file", limit = 50) {
    return this.request(`/api/v1/fs/find${queryString({ directory, query, type, limit })}`);
  }
  files(directory) { return this.request(`/api/v1/fs/files${queryString({ directory })}`); }
  shell(id, command) { return this.json(`/api/v1/session/${encodeURIComponent(id)}/shell`, "POST", { command }); }
  fsRead(directory, path) {
    return this.request(`/api/v1/fs/read${queryString({ directory, path })}`);
  }
}

export const api = new ByokeApi();
