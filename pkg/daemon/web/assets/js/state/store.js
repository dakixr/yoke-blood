// @ts-check

import { readPreferences } from "./preferences.js";
import { readPendingSubmissions, readSubmissionOrder, readTurnBoundaries, writePendingSubmissions, writeSubmissionOrder, writeTurnBoundaries } from "./local-state.js";
import { transitionInput } from "./input-lifecycle.js";

/** @typedef {(state: AppState) => unknown} Selector */

/**
 * @typedef {Object} AppState
 * @property {{status:string,current:boolean,streamHealthy?:boolean,deltaUpdates?:boolean,error:string|null,serverInstanceID:string|null}} connection
 * @property {{required:boolean,token:string|null}} auth
 * @property {any|null} capabilities
 * @property {Object<string, any>} sessions
 * @property {string[]} sessionOrder
 * @property {string[]} archivedOrder
 * @property {number} archivedTotal
 * @property {string|null} sessionsCursor
 * @property {string|null} archivedCursor
 * @property {Object<string, any>} active
 * @property {Object<string, {permissions:number,questions:number}>} attention
 * @property {Object<string, any>} sessionData
 * @property {Object<string, any>} delegation
 * @property {Object<string, any>} locations
 * @property {any[]} providers
 * @property {any[]} commands
 * @property {any[]} recentLocations
 * @property {{theme:string,colorTheme:string}} preferences
 * @property {any} globalSettings
 * @property {{selectedSessionID:string|null,newSession:boolean,sidebarOpen:boolean,sidebarProjectScope:string,sidebarSettledOpen:boolean,inspector:any|null,search:string,searching:boolean,searchResults:string[],commandPaletteOpen:boolean,settingsOpen:boolean,notice:string|null,noticePending:boolean,doneUnreviewed:Object<string,boolean>}} ui
 * @property {Object<string, any>} drafts
 */

function restoredPendingSubmissions() {
  const saved = readPendingSubmissions();
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).filter(([, items]) =>
    items && typeof items === "object" && !Array.isArray(items),
  ).map(([id, items]) => [id, {
    pendingSubmissions: Object.fromEntries(Object.entries(items).filter(([, item]) =>
      item && typeof item === "object" && item.id && item.prompt,
    ).map(([inputID, item]) => [inputID, {
      ...transitionInput(item, item.status === "sending" ? { status: "checking" } : {}),
    }])),
  }]));
}

function restoredSessionData() {
  const data = restoredPendingSubmissions();
  const saved = readTurnBoundaries();
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return data;
  for (const [id, boundaries] of Object.entries(saved)) {
    if (boundaries && typeof boundaries === "object" && !Array.isArray(boundaries)) {
      data[id] = { ...data[id], turnBoundaries: boundaries };
    }
  }
  const order = readSubmissionOrder();
  if (order && typeof order === "object" && !Array.isArray(order)) {
    for (const [id, items] of Object.entries(order)) {
      if (Array.isArray(items)) data[id] = { ...data[id], submissionOrder: items.filter((item) => typeof item === "string") };
    }
  }
  return data;
}

function pendingSubmissionsChanged(previous, next) {
  const ids = new Set([...Object.keys(previous), ...Object.keys(next)]);
  return [...ids].some((id) => previous[id]?.pendingSubmissions !== next[id]?.pendingSubmissions);
}

const initialState = () => ({
  connection: { status: "idle", current: false, streamHealthy: false, deltaUpdates: false, error: null, serverInstanceID: null },
  auth: { required: false, token: null },
  capabilities: null,
  sessions: {},
  sessionOrder: [],
  archivedOrder: [],
  archivedTotal: 0,
  sessionsCursor: null,
  archivedCursor: null,
  active: {},
  attention: {},
  sessionData: restoredSessionData(),
  delegation: {},
  locations: {},
  providers: [],
  commands: [],
  recentLocations: [],
  preferences: readPreferences(),
  globalSettings: { snapshot: null, draft: null, loading: false, saving: false, error: null, conflict: false, saved: false },
  ui: {
    selectedSessionID: null,
    newSession: false,
    sidebarOpen: true,
    sidebarProjectScope: "",
    sidebarSettledOpen: false,
    inspector: null,
    search: "",
    searching: false,
    searchResults: [],
    commandPaletteOpen: false,
    settingsOpen: false,
    notice: null,
    noticePending: false,
    doneUnreviewed: {},
  },
  drafts: {},
});

let state = initialState();
const listeners = new Set();

export const store = {
  getState() {
    return state;
  },
  /** @param {(current: AppState) => AppState} updater */
  setState(updater) {
    const next = updater(state);
    if (next === state) return;
    if (next.sessionData !== state.sessionData && pendingSubmissionsChanged(state.sessionData, next.sessionData)) {
      const pending = Object.fromEntries(Object.entries(next.sessionData)
        .filter(([, data]) => Object.keys(data?.pendingSubmissions || {}).length)
        .map(([id, data]) => [id, data.pendingSubmissions]));
      try { writePendingSubmissions(pending); } catch { /* Keep the in-memory submission visible. */ }
    }
    if (next.sessionData !== state.sessionData && [...new Set([...Object.keys(state.sessionData), ...Object.keys(next.sessionData)])]
      .some((id) => state.sessionData[id]?.turnBoundaries !== next.sessionData[id]?.turnBoundaries)) {
      const boundaries = Object.fromEntries(Object.entries(next.sessionData)
        .filter(([, data]) => Object.keys(data?.turnBoundaries || {}).length)
        .map(([id, data]) => [id, data.turnBoundaries]));
      try { writeTurnBoundaries(boundaries); } catch { /* Keep in-memory boundaries. */ }
    }
    if (next.sessionData !== state.sessionData && [...new Set([...Object.keys(state.sessionData), ...Object.keys(next.sessionData)])]
      .some((id) => state.sessionData[id]?.submissionOrder !== next.sessionData[id]?.submissionOrder)) {
      const order = Object.fromEntries(Object.entries(next.sessionData)
        .filter(([, data]) => data?.submissionOrder?.length)
        .map(([id, data]) => [id, data.submissionOrder]));
      try { writeSubmissionOrder(order); } catch { /* Keep in-memory order. */ }
    }
    state = next;
    for (const listener of listeners) listener();
  },
  /** @param {() => void} listener */
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  reset() {
    state = initialState();
    for (const listener of listeners) listener();
  },
};
