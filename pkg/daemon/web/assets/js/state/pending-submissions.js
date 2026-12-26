// @ts-check

import { transitionInput } from "./input-lifecycle.js";

export function pendingSubmissionLabel(item) {
  const status = item.status;
  if (status === "checking") return "Checking outcome";
  if (status === "outcome-unknown") return "Outcome unknown. Check the conversation before retrying";
  if (status === "failed") return "Not sent";
  if (item.paused && ["accepted", "reserved"].includes(status)) return "Paused";
  if (item.delivery === "queue" && ["accepted", "reserved"].includes(status)) return "Queued";
  if (item.delivery === "steer" && item.steering && ["sending", "accepted", "reserved"].includes(status)) return "Steering requested";
  return "";
}

export function turnBoundaryKey(turnID, inputID = null) {
  return inputID ? JSON.stringify([turnID, inputID]) : String(turnID);
}

export function liveItemBoundary(data, turnID, inputID = null) {
  return turnID == null ? null : data.turnBoundaries?.[turnBoundaryKey(turnID, inputID)] ?? null;
}

export function anchorLiveItems(items, inputID) {
  return Object.fromEntries(Object.entries(items || {}).map(([id, item]) => [id, {
    ...item, beforeInputID: item.beforeInputID || inputID,
  }]));
}

export function updatePendingSubmission(data, id, patch) {
  const current = data.pendingSubmissions?.[id];
  if (!current) return data;
  const item = transitionInput(current, patch);
  if (item.status === "settled" && (data.messages || []).some((message) =>
    message.type === "user" && message.inputID === id)) return removePendingSubmission(data, id);
  const next = {
    ...data,
    pendingSubmissions: {
      ...data.pendingSubmissions,
      [id]: item,
    },
  };
  return item.status === "failed" ? releaseSubmissionAnchors(next, id) : next;
}

function releaseSubmissionAnchors(data, id) {
  const ids = Object.keys(data.pendingSubmissions);
  const order = data.submissionOrder || ids;
  const index = order.indexOf(id);
  const nextAnchor = index < 0 ? null : order[index + 1] || null;
  const reanchor = (items) => Object.fromEntries(Object.entries(items || {}).map(([key, item]) => [
    key, item.beforeInputID === id ? { ...item, beforeInputID: nextAnchor } : item,
  ]));
  const turnBoundaries = Object.fromEntries(Object.entries(data.turnBoundaries || {}).flatMap(([turnID, boundary]) =>
    boundary !== id ? [[turnID, boundary]] : nextAnchor ? [[turnID, nextAnchor]] : []));
  return {
    ...data,
    liveAssistants: reanchor(data.liveAssistants),
    liveTools: reanchor(data.liveTools),
    turnBoundaries,
    submissionOrder: order.filter((inputID) => inputID !== id),
  };
}

export function removePendingSubmission(data, id, { releaseAnchors = false } = {}) {
  if (!data.pendingSubmissions?.[id]) return data;
  const next = releaseAnchors ? releaseSubmissionAnchors(data, id) : data;
  const pendingSubmissions = { ...next.pendingSubmissions };
  delete pendingSubmissions[id];
  return { ...next, pendingSubmissions };
}

export function reconcilePendingSubmissions(data, messages) {
  let next = data;
  for (const message of messages) {
    if (message.type === "user" && message.inputID) {
      next = updatePendingSubmission(next, message.inputID, {
        saved: true, savedEntryID: message.id,
        serverTimeCreated: next.pendingSubmissions?.[message.inputID]?.serverTimeCreated || message.timeCreated,
      });
      if (next.pendingSubmissions?.[message.inputID]?.status === "settled") {
        next = removePendingSubmission(next, message.inputID);
      }
    }
    else if (message.type === "assistant" && message.inputID) next = updatePendingSubmission(next, message.inputID, { status: "active" });
  }
  return next;
}
