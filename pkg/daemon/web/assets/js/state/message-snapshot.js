// @ts-check

import { effectiveAssistantPhase, projectedMessageText } from "../lib/messages.js";
import { liveItemBoundary, reconcilePendingSubmissions, updatePendingSubmission } from "./pending-submissions.js";

// Pure steps that bring a page of messages, live output and pending prompts together.

export function inputStatusObservation(input) {
  if (input?.outcomeUnknown) return "outcome-unknown";
  if (input?.settled) return "settled";
  return input?.state === "promoted" ? "reserved" : "accepted";
}

export function hydrateActivePrompt(data, activeInput) {
  const current = data.livePrompt;
  const submission = activeInput && data.pendingSubmissions?.[activeInput.id];
  if (submission) {
    if (submission.status === "settled") return data;
    data = updatePendingSubmission(data, activeInput.id, {
      status: "reserved",
      prompt: activeInput.prompt ?? submission.prompt,
      delivery: activeInput.delivery ?? submission.delivery,
      serverTimeCreated: activeInput.timeCreated ?? submission.serverTimeCreated,
    });
  }
  // A read begun after a local submit can still precede its server admission.
  if (current?.optimistic && current.id !== activeInput?.id) return data;
  const pendingPrompts = { ...(data.pendingPrompts || {}) };
  if (activeInput) delete pendingPrompts[activeInput.id];
  const isNew = activeInput && current?.id !== activeInput.id;
  const sequence = isNew ? (data.liveTimelineSequence || 0) + 1 : current?.sequence;
  const anchorPrevious = (items) => Object.fromEntries(Object.entries(items || {}).map(([id, item]) => [
    id, isNew && item.inputID !== activeInput.id
      ? { ...item, beforeInputID: item.beforeInputID || activeInput.id } : item,
  ]));
  return {
    ...data,
    pendingPrompts,
    liveTimelineSequence: isNew ? sequence : data.liveTimelineSequence,
    liveAssistants: anchorPrevious(data.liveAssistants),
    liveTools: anchorPrevious(data.liveTools),
    livePrompt: activeInput && !submission && !messagesContainPrompt(data.messages || [], activeInput)
      ? { ...activeInput, optimistic: false, sequence } : null,
  };
}

export function discardRemovedBranchAnchors(data, messages, { complete = false } = {}) {
  const retained = new Set(messages.map((message) => message.inputID).filter(Boolean));
  const referenced = new Set([
    ...Object.keys(data.pendingSubmissions || {}),
    ...Object.values(data.turnBoundaries || {}),
    data.livePrompt?.id,
    ...Object.values(data.liveAssistants || {}).flatMap((item) => [item.inputID, item.beforeInputID]),
    ...Object.values(data.liveTools || {}).flatMap((item) => [item.inputID, item.beforeInputID]),
  ].filter(Boolean));
  const previous = [
    ...(data.messages || []).map((message) => message.inputID),
    ...(data.unloadedInputIDs || []),
    ...(complete ? data.submissionOrder || [] : []),
    ...(complete ? Object.values(data.pendingSubmissions || {}).filter((item) => item.lifecycle?.saved).map((item) => item.id) : []),
  ];
  const unloadedInputIDs = [...new Set(previous.filter((id) => id && referenced.has(id) && !retained.has(id)))];
  // A partial rebase can omit an older input that a later page will restore.
  if (!complete) return unloadedInputIDs.length || data.unloadedInputIDs?.length
    ? { ...data, unloadedInputIDs } : data;
  const removed = new Set(previous.filter((id) => id && !retained.has(id) &&
    (!data.pendingSubmissions?.[id] || data.pendingSubmissions[id].lifecycle?.saved) && data.livePrompt?.id !== id));
  if (!removed.size) return data.unloadedInputIDs?.length ? { ...data, unloadedInputIDs: [] } : data;
  const pendingSubmissions = Object.fromEntries(Object.entries(data.pendingSubmissions || {}).filter(([id]) => !removed.has(id)));
  const keep = (items) => Object.fromEntries(Object.entries(items || {}).flatMap(([id, item]) => {
    if (removed.has(item.inputID)) return [];
    if (!removed.has(item.beforeInputID)) return [[id, item]];
    return item.inputID && (retained.has(item.inputID) || pendingSubmissions[item.inputID])
      ? [[id, { ...item, beforeInputID: null }]] : [];
  }));
  const turnBoundaries = Object.fromEntries(Object.entries(data.turnBoundaries || {}).filter(([, inputID]) => !removed.has(inputID)));
  return {
    ...data,
    unloadedInputIDs: [],
    pendingSubmissions,
    liveAssistants: keep(data.liveAssistants),
    liveTools: keep(data.liveTools),
    turnBoundaries,
    submissionOrder: (data.submissionOrder || []).filter((id) => !removed.has(id)),
  };
}

export function reconcileMessageSnapshot(state, sessionID) {
  const data = state.sessionData[sessionID];
  if (!data) return state;
  const messages = data.messages || [];
  const turnID = state.active[sessionID]?.turnID ?? null;
  return {
    ...state,
    sessionData: {
      ...state.sessionData,
      [sessionID]: {
        ...reconcilePendingSubmissions(data, messages),
        livePrompt: reconcileLivePrompt(data.livePrompt, messages),
        liveAssistants: reconcileLiveAssistants(data.liveAssistants || {}, messages, turnID),
        liveTools: reconcileLiveTools(data.liveTools || {}, messages, turnID),
      },
    },
  };
}

export function eventInvalidatesMessages(event) {
  return (event.type === "session.message.updated" && Boolean(event.durable)) ||
    ["session.tool.ended", "session.interrupted", "session.runtime.failed", "session.prompt.settled", "session.shell.ended"].includes(event.type) ||
    (event.type === "session.active.changed" && event.data?.state !== "running");
}

export function promptAttachments(items) {
  return items.map((item) => ({ type: "file", uri: item.uri, name: item.name, mime: item.mime }));
}

export function messagesContainPrompt(messages, livePrompt) {
  return Boolean(
    livePrompt?.id &&
    messages.some((message) => message.type === "user" && message.inputID === livePrompt.id),
  );
}

export function reconcileLivePrompt(livePrompt, messages) {
  return livePrompt && !messagesContainPrompt(messages, livePrompt) ? livePrompt : null;
}

export function liveEventCoalesceKey(event) {
  return `${event.sessionID || "global"}:${event.type}`;
}

export function mergeLatestMessageSnapshot(current, latest) {
  if (!current.length) return latest;
  if (!latest.length) return current;
  const latestIDs = new Set(latest.map((message) => message.id));
  const overlap = current.findIndex((message) => latestIDs.has(message.id));
  if (overlap < 0) return dedupeMessages([...current, ...latest]);
  const older = current.slice(0, overlap).filter((message) => !latestIDs.has(message.id));
  return dedupeMessages([...older, ...latest]);
}

export function dedupeMessages(messages) {
  const seen = new Set();
  return messages.filter((message) => {
    if (!message?.id || seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
}

export function reconcileLiveAssistants(liveAssistants, messages, activeTurnID = null) {
  let inputID = null;
  const candidates = [];
  const boundaryIndexes = new Map();
  for (const [index, message] of messages.entries()) {
    if (message.type === "user" && message.inputID) boundaryIndexes.set(message.inputID, index);
    if (message.type === "user") inputID = message.inputID || null;
    if (message.type === "assistant") candidates.push({
      id: message.id,
      index,
      inputID: message.inputID || inputID,
      phase: effectiveAssistantPhase(message),
      text: projectedMessageText(message),
      time: Date.parse(message.timeCreated || ""),
    });
  }
  const used = new Set();
  const savedIDs = new Set(messages.map((message) => message.id));
  const next = {};
  for (const [key, live] of Object.entries(liveAssistants)) {
    if (live.entryID) {
      if (!savedIDs.has(live.entryID)) next[key] = live;
      continue;
    }
    // Older events have no canonical entry ID. Keep their fallback within the
    // same input section so repeated text cannot consume another turn's output.
    const liveTime = Date.parse(live.timeCreated || "");
    const matches = candidates.filter((candidate) => {
      if (used.has(candidate.id)) return false;
      if (candidate.phase !== (live.phase || null) || candidate.text !== String(live.content || "")) return false;
      if (live.inputID && candidate.inputID !== live.inputID) return false;
      if (live.beforeInputID && candidate.inputID === live.beforeInputID) return false;
      if (live.beforeInputID && candidate.index >= (boundaryIndexes.get(live.beforeInputID) ?? Infinity)) return false;
      if (!Number.isFinite(liveTime) || !Number.isFinite(candidate.time)) return true;
      return Math.abs(candidate.time - liveTime) <= 2000;
    });
    if (matches.length === 1) {
      used.add(matches[0].id);
      continue;
    }
    if (activeTurnID === null || (live.turnID !== null && live.turnID !== activeTurnID)) {
      if (live.beforeInputID) next[key] = live;
      continue;
    }
    next[key] = live;
  }
  return next;
}

export function reconcileLiveTools(liveTools, messages, activeTurnID = null) {
  const persistedCalls = new Set(
    messages.flatMap((message) => (message.toolCalls || []).map((call) => call.id)),
  );
  const persistedResults = new Set(
    messages
      .filter((message) => message.type === "tool" && message.callID)
      .map((message) => message.callID),
  );
  const next = {};
  for (const [callID, live] of Object.entries(liveTools)) {
    if (persistedResults.has(callID)) continue;
    // Call checkpoints can precede saved results, including after turn settlement.
    if (persistedCalls.has(callID) && !["pending", "running"].includes(live.status)) {
      next[callID] = live;
      continue;
    }
    if (activeTurnID === null || (live.turnID !== null && live.turnID !== activeTurnID)) {
      if (live.beforeInputID) next[callID] = live;
      continue;
    }
    next[callID] = live;
  }
  return next;
}

export function mergeLiveToolSnapshot(current, calls, observedRevisions = null) {
  const liveTools = { ...(current.liveTools || {}) };
  let sequence = current.liveTimelineSequence || 0;
  for (const call of calls) {
    if (!call?.id) continue;
    const previous = liveTools[call.id];
    const snapshotRevision = Number.isFinite(call.callRevision) ? call.callRevision : null;
    if (observedRevisions && (previous?.callRevision || 0) >
        (snapshotRevision ?? observedRevisions.get(call.id) ?? 0)) continue;
    if (!previous) sequence += 1;
    liveTools[call.id] = {
      callID: call.id,
      callRevision: Math.max(previous?.callRevision || 0, snapshotRevision || 0),
      sequence: previous?.sequence ?? sequence,
      status: ["pending", "running"].includes(call.status) ? "running" : call.status,
      name: call.toolName || previous?.name || "tool",
      arguments: call.arguments?.raw || previous?.arguments || "",
      iteration: call.iteration ?? previous?.iteration ?? null,
      turnID: call.turnID ?? previous?.turnID ?? null,
      inputID: call.inputID ?? previous?.inputID ?? null,
      beforeInputID: previous?.beforeInputID ?? liveItemBoundary(current, call.turnID, call.inputID ?? previous?.inputID),
      startedAt: call.time?.started || previous?.startedAt || null,
      endedAt: call.time?.ended || previous?.endedAt || null,
      ok: call.status === "ok" ? true : ["failed", "cancelled"].includes(call.status) ? false : null,
      resultPreview: call.resultPreview ?? previous?.resultPreview ?? null,
      result: call.delegatedTask ? { ok: true, data: call.delegatedTask } : call.result ?? previous?.result ?? null,
    };
  }
  return { liveTools, liveTimelineSequence: sequence };
}

export function provisionalSessionTitle(text) {
  const title = String(text || "").trim().replace(/\s+/g, " ").slice(0, 72);
  return title || "New session";
}
