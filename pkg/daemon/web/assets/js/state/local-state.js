// @ts-check

const DRAFTS_KEY = "yoke.web.drafts.v1";
const SESSION_COMPOSER_DRAFTS_KEY = "yoke.web.sessionComposerDrafts.v1";
const PENDING_SUBMISSIONS_KEY = "yoke.web.pendingSubmissions.v1";
const TURN_BOUNDARIES_KEY = "yoke.web.turnBoundaries.v1";
const SUBMISSION_ORDER_KEY = "yoke.web.submissionOrder.v1";
const REVIEWED_KEY = "yoke.web.reviewed.v1";
const DONE_KEY = "yoke.web.done.v1";
const SCROLL_KEY = "yoke.web.scroll.v1";
const SCROLL_ANCHOR_KEY = "yoke.web.scrollAnchor.v1";
const TOKEN_KEY = "yoke.web.token";

function readJSON(storage, key, fallback) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function readDrafts() {
  return readJSON(localStorage, DRAFTS_KEY, {});
}

export function writeDrafts(value) {
  localStorage.setItem(DRAFTS_KEY, JSON.stringify(value));
}

export function readSessionComposerDrafts() {
  return readJSON(sessionStorage, SESSION_COMPOSER_DRAFTS_KEY, {});
}

export function writeSessionComposerDrafts(value) {
  sessionStorage.setItem(SESSION_COMPOSER_DRAFTS_KEY, JSON.stringify(value));
}

export function readPendingSubmissions() {
  return readJSON(sessionStorage, PENDING_SUBMISSIONS_KEY, {});
}

export function writePendingSubmissions(value) {
  sessionStorage.setItem(PENDING_SUBMISSIONS_KEY, JSON.stringify(value));
}

export function readTurnBoundaries() {
  return readJSON(sessionStorage, TURN_BOUNDARIES_KEY, {});
}

export function writeTurnBoundaries(value) {
  sessionStorage.setItem(TURN_BOUNDARIES_KEY, JSON.stringify(value));
}

export function readSubmissionOrder() {
  return readJSON(sessionStorage, SUBMISSION_ORDER_KEY, {});
}

export function writeSubmissionOrder(value) {
  sessionStorage.setItem(SUBMISSION_ORDER_KEY, JSON.stringify(value));
}

export function readReviewed() {
  return readJSON(localStorage, REVIEWED_KEY, {});
}

export function writeReviewed(value) {
  localStorage.setItem(REVIEWED_KEY, JSON.stringify(value));
}

export function readDone() {
  return readJSON(localStorage, DONE_KEY, {});
}

export function writeDone(value) {
  localStorage.setItem(DONE_KEY, JSON.stringify(value));
}

export function getScroll(sessionID) {
  return Number(readJSON(sessionStorage, SCROLL_KEY, {})[sessionID] || 0);
}

export function setScroll(sessionID, value) {
  const data = readJSON(sessionStorage, SCROLL_KEY, {});
  data[sessionID] = Math.max(0, Math.round(value));
  sessionStorage.setItem(SCROLL_KEY, JSON.stringify(data));
}

export function getScrollAnchor(sessionID) {
  const anchor = readJSON(sessionStorage, SCROLL_ANCHOR_KEY, {})[sessionID];
  return typeof anchor?.key === "string" && Number.isFinite(anchor.offset) ? anchor : null;
}

export function setScrollAnchor(sessionID, anchor) {
  const anchors = readJSON(sessionStorage, SCROLL_ANCHOR_KEY, {});
  delete anchors[sessionID];
  if (anchor) anchors[sessionID] = anchor;
  while (Object.keys(anchors).length > 100) delete anchors[Object.keys(anchors)[0]];
  sessionStorage.setItem(SCROLL_ANCHOR_KEY, JSON.stringify(anchors));
}

export function readToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function writeToken(token) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}
