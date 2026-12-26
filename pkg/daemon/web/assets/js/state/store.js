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

// Parts of a session's data that outlive the page.
const SAVED = [
  { field: "pendingSubmissions", filled: (value) => Object.keys(value || {}).length > 0, write: writePendingSubmissions },
  { field: "turnBoundaries", filled: (value) => Object.keys(value || {}).length > 0, write: writeTurnBoundaries },
  { field: "submissionOrder", filled: (value) => value?.length > 0, write: writeSubmissionOrder },
];

/** Every event passes here, so it looks only at the sessions that changed. */
function saveSessionData(previous, next) {
  const changed = new Set();
  for (const id of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (previous[id] === next[id]) continue;
    for (const part of SAVED) if (previous[id]?.[part.field] !== next[id]?.[part.field]) changed.add(part);
  }
  for (const { field, filled, write } of changed) {
    // Without storage the state in memory still counts.
    try { write(Object.fromEntries(Object.entries(next).filter(([, data]) => filled(data?.[field])).map(([id, data]) => [id, data[field]]))); } catch { /* See above. */ }
  }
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
    if (next.sessionData !== state.sessionData) saveSessionData(state.sessionData, next.sessionData);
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
