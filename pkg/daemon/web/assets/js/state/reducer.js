// @ts-check

import { callOutcome } from "../lib/tool-outcome.js";
import { anchorLiveItems, liveItemBoundary, removePendingSubmission, updatePendingSubmission } from "./pending-submissions.js";

function copySessionData(state, sessionID) {
  return { ...(state.sessionData[sessionID] || {}) };
}

function withAttentionCount(state, sessionID, field, count) {
  const current = state.attention[sessionID];
  const attention = field === "permissions"
    ? { permissions: count, questions: current?.questions || 0 }
    : { permissions: current?.permissions || 0, questions: count };
  return {
    ...state,
    attention: { ...state.attention, [sessionID]: attention },
  };
}

function nextLiveSequence(data) {
  const next = (data.liveTimelineSequence || 0) + 1;
  data.liveTimelineSequence = next;
  return next;
}

function assistantEventKey(event) {
  const turnID = event.data?.turnID ?? "turn";
  const iteration = event.data?.iteration ?? "iteration";
  const phase = event.data?.phase || "assistant";
  return event.data?.entryID ? `entry:${event.data.entryID}:${phase}`
    : event.data?.inputID ? `${event.data.inputID}:${turnID}:${iteration}:${phase}` : `${turnID}:${iteration}:${phase}`;
}

function toolCallID(event) {
  return event.data?.tool_call_id || event.data?.toolCallID || null;
}

export function mergeSessionInfo(current, incoming, { preserveQueue = false } = {}) {
  if (!current) return incoming;
  const currentQueueRevision = Number(current.queue?.revision ?? -1);
  const incomingQueueRevision = Number(incoming.queue?.revision ?? -1);
  // List summaries omit the offer; a single-session response explicitly clears it with null.
  const merged = !Object.prototype.hasOwnProperty.call(current, "coldCompaction") ||
    Object.prototype.hasOwnProperty.call(incoming, "coldCompaction")
    ? incoming : { ...incoming, coldCompaction: current.coldCompaction };
  if (preserveQueue && currentQueueRevision > incomingQueueRevision) {
    return { ...merged, queue: current.queue };
  }
  return merged;
}

export function mergeSessionSummary(state, session, options = {}) {
  const merged = mergeSessionInfo(state.sessions[session.id], session, options);
  return {
    ...state,
    sessions: { ...state.sessions, [session.id]: merged },
  };
}

export function installActiveSnapshot(state, active) {
  const done = { ...state.ui.doneUnreviewed };
  const sessionData = { ...state.sessionData };
  for (const [sessionID, current] of Object.entries(active)) {
    if (current?.state && current.state !== "idle") done[sessionID] = false;
    if (current?.inputID && ["running", "stopping", "waiting_input"].includes(current.state)) {
      sessionData[sessionID] = updatePendingSubmission(sessionData[sessionID] || {}, current.inputID, { status: "active" });
    }
  }
  return {
    ...state,
    active,
    sessionData,
    ui: { ...state.ui, doneUnreviewed: done },
  };
}

export function reducePublicEvent(state, event) {
  const sessionID = event.sessionID || null;
  let next = state;
  if (sessionID && event.durable?.seq) {
    const sessionData = copySessionData(next, sessionID);
    sessionData.latestSeq = Math.max(sessionData.latestSeq || 0, event.durable.seq);
    next = {
      ...next,
      sessionData: { ...next.sessionData, [sessionID]: sessionData },
    };
  }

  if (event.type === "server.connected") {
    return {
      ...next,
      connection: {
        ...next.connection,
        status: "connected",
        serverInstanceID: event.data?.serverInstanceID || null,
        deltaUpdates: event.data?.deltaUpdates === true,
      },
    };
  }
  if (!sessionID) return next;

  if (event.type === "session.active.changed") {
    const current = {
      state: event.data?.state || "idle",
      turnID: event.data?.turnID ?? null,
      executionID: event.data?.executionID ?? null,
      inputID: event.data?.inputID ?? null,
      startedAt: event.data?.startedAt ?? null,
      error: event.data?.error ?? null,
      lastError: event.data?.lastError ?? event.data?.error ?? null,
      activity: event.data?.activity ?? null,
    };
    const done = { ...next.ui.doneUnreviewed };
    const active = { ...next.active };
    if (current.state === "idle") {
      delete active[sessionID];
    } else {
      active[sessionID] = current;
      done[sessionID] = false;
    }
    const data = copySessionData(next, sessionID);
    const sessionData = current.inputID && ["running", "stopping", "waiting_input"].includes(current.state)
      ? { ...next.sessionData, [sessionID]: updatePendingSubmission(data, current.inputID, { status: "active" }) }
      : next.sessionData;
    return {
      ...next,
      active,
      sessionData,
      ui: { ...next.ui, doneUnreviewed: done },
    };
  }

  const data = copySessionData(next, sessionID);
  const outputInputID = event.data?.inputID ?? event.data?.call?.inputID;
  const eventTurnID = event.data?.turnID ?? event.data?.call?.turnID;
  const runtime = next.active?.[sessionID];
  const boundaryInputID = outputInputID ?? (eventTurnID != null && runtime?.turnID === eventTurnID ? runtime.inputID : null);
  if (outputInputID && (event.type === "session.message.updated" || event.type.startsWith("session.tool."))) {
    Object.assign(data, updatePendingSubmission(data, outputInputID, { status: "active" }));
  }
  if (event.data?.call && event.type.startsWith("session.tool.")) {
    const call = event.data.call;
    if (!call.id) return next;
    const current = data.liveTools?.[call.id];
    const revision = event.data.callRevision || 0;
    if (current?.callRevision && revision <= current.callRevision) return next;
    data.liveTools = {
      ...(data.liveTools || {}),
      [call.id]: {
        ...current,
        callID: call.id,
        callRevision: revision,
        sequence: current?.sequence ?? nextLiveSequence(data),
        status: ["pending", "running"].includes(call.status) ? "running" : call.status,
        name: call.toolName || current?.name || "tool",
        arguments: call.arguments?.raw ?? current?.arguments ?? "",
        iteration: call.iteration ?? current?.iteration ?? null,
        turnID: call.turnID ?? current?.turnID ?? null,
        inputID: event.data?.inputID ?? call.inputID ?? current?.inputID ?? null,
        beforeInputID: current?.beforeInputID ?? liveItemBoundary(data, call.turnID ?? event.data?.turnID, boundaryInputID),
        startedAt: call.time?.started ?? current?.startedAt ?? null,
        endedAt: call.time?.ended ?? null,
        ok: call.status === "ok" ? true : ["failed", "cancelled"].includes(call.status) ? false : null,
        resultPreview: call.resultPreview ?? current?.resultPreview ?? null,
        result: call.delegatedTask ? { ok: true, data: call.delegatedTask } : current?.result ?? null,
      },
    };
  } else if (event.type === "session.permission.requested") {
    const current = data.permissions || [];
    data.permissions = [
      ...current.filter((item) => item.id !== event.data?.id),
      event.data,
    ];
    next = withAttentionCount(next, sessionID, "permissions", data.permissions.length);
  } else if (event.type === "session.permission.resolved") {
    data.permissions = (data.permissions || []).filter(
      (item) => item.id !== event.data?.requestID,
    );
    next = withAttentionCount(next, sessionID, "permissions", data.permissions.length);
  } else if (event.type === "session.question.requested") {
    const current = data.questions || [];
    data.questions = [
      ...current.filter((item) => item.id !== event.data?.id),
      event.data,
    ];
    next = withAttentionCount(next, sessionID, "questions", data.questions.length);
  } else if (event.type === "session.question.resolved") {
    data.questions = (data.questions || []).filter(
      (item) => item.id !== event.data?.requestID,
    );
    next = withAttentionCount(next, sessionID, "questions", data.questions.length);
  } else if (event.type === "session.runtime.failed") {
    data.lastError = event.data?.error || "Agent execution failed.";
    next = {
      ...next,
      ui: {
        ...next.ui,
        doneUnreviewed: { ...next.ui.doneUnreviewed, [sessionID]: false },
      },
    };
  } else if (event.type === "session.interrupted") {
    const turnID = event.data?.turnID;
    const inputID = event.data?.inputID;
    const matches = (item) => item.turnID === turnID && (
      inputID ? !item.inputID || item.inputID === inputID : !item.inputID
    );
    if (turnID != null) {
      data.liveAssistants = Object.fromEntries(Object.entries(data.liveAssistants || {}).map(([id, item]) => [
        id, matches(item) ? { ...item, interrupted: true } : item,
      ]));
      data.liveTools = Object.fromEntries(Object.entries(data.liveTools || {}).map(([id, item]) => [
        id, matches(item) ? { ...item, status: "cancelled" } : item,
      ]));
    }
  } else if (event.type === "session.selection.changed") {
    data.contextUsage = null;
    const session = next.sessions[sessionID];
    if (session) {
      next = {
        ...next,
        sessions: {
          ...next.sessions,
          [sessionID]: { ...session, contextUsage: null, coldCompaction: null },
        },
      };
    }
  } else if (event.type === "session.prompt.admitted") {
    const inputID = event.data?.inputID;
    if (inputID) {
      // The journal event can precede the admission storage commit.
      if (event.time) Object.assign(data, updatePendingSubmission(data, inputID, { serverTimeCreated: event.time }));
      if (data.livePrompt?.id === inputID) data.livePrompt = { ...data.livePrompt, optimistic: false };
      data.pendingPrompts = {
        ...(data.pendingPrompts || {}),
        [inputID]: {
          id: inputID,
          // A browser-scope metadata event does not establish an empty prompt.
          prompt: event.data?.prompt ?? data.pendingPrompts?.[inputID]?.prompt ??
            (data.livePrompt?.id === inputID ? data.livePrompt.prompt : null),
          delivery: event.data?.delivery || "steer",
          timeCreated: event.time || null,
          notification: event.data?.notification ?? null,
        },
      };
    }
  } else if (event.type === "session.prompt.edited") {
    const inputID = event.data?.inputID;
    if (inputID && data.pendingSubmissions?.[inputID]) {
      const local = data.pendingSubmissions[inputID];
      Object.assign(data, updatePendingSubmission(data, inputID, {
        prompt: event.data?.prompt ?? local.prompt,
        delivery: event.data?.delivery ?? local.delivery,
      }));
    }
    if (inputID && data.pendingPrompts?.[inputID]) {
      data.pendingPrompts = {
        ...data.pendingPrompts,
        [inputID]: {
          ...data.pendingPrompts[inputID],
          prompt: event.data?.prompt || data.pendingPrompts[inputID].prompt,
          delivery: event.data?.delivery || data.pendingPrompts[inputID].delivery,
        },
      };
    }
  } else if (event.type === "session.prompt.removed") {
    const inputID = event.data?.inputID;
    if (inputID) Object.assign(data, removePendingSubmission(data, inputID, { releaseAnchors: true }));
    if (inputID && data.livePrompt?.id === inputID) data.livePrompt = null;
    if (inputID && data.pendingPrompts?.[inputID]) {
      const pendingPrompts = { ...data.pendingPrompts };
      delete pendingPrompts[inputID];
      data.pendingPrompts = pendingPrompts;
    }
  } else if (event.type === "session.prompt.promoted") {
    const inputID = event.data?.inputID;
    const admitted = inputID ? data.pendingPrompts?.[inputID] : null;
    const localSubmission = inputID && data.pendingSubmissions?.[inputID];
    if (localSubmission) Object.assign(data, updatePendingSubmission(data, inputID, { status: "reserved" }));
    if (admitted) {
      const alreadyDurable = (data.messages || []).some(
        (message) => message.type === "user" && message.inputID === inputID,
      );
      const currentTime = Date.parse(data.livePrompt?.timeCreated || "");
      const admittedTime = Date.parse(admitted.timeCreated || "");
      const currentIsNewer = Boolean(
        data.livePrompt?.id !== inputID &&
        Number.isFinite(currentTime) &&
        Number.isFinite(admittedTime) &&
        currentTime > admittedTime,
      );
      if (!localSubmission && !alreadyDurable && !currentIsNewer) {
        data.liveAssistants = anchorLiveItems(data.liveAssistants, inputID);
        data.liveTools = anchorLiveItems(data.liveTools, inputID);
        data.livePrompt = { ...admitted, sequence: nextLiveSequence(data) };
      }
      data.lastError = null;
      const pendingPrompts = { ...data.pendingPrompts };
      delete pendingPrompts[inputID];
      data.pendingPrompts = pendingPrompts;
    }
  } else if (event.type === "session.message.updated" && !event.durable) {
    const key = assistantEventKey(event);
    const current = data.liveAssistants?.[key];
    data.liveAssistants = {
      ...(data.liveAssistants || {}),
      [key]: {
        ...current,
        id: key,
        sequence: current?.sequence ?? nextLiveSequence(data),
        iteration: event.data?.iteration ?? null,
        timeCreated: current?.timeCreated || event.time || null,
        phase: event.data?.phase || null,
        content: event.data?.content || "",
        entryID: event.data?.entryID ?? current?.entryID ?? null,
        turnID: event.data?.turnID ?? null,
        inputID: event.data?.inputID ?? current?.inputID ?? null,
        beforeInputID: current?.beforeInputID ?? liveItemBoundary(data, event.data?.turnID, boundaryInputID),
      },
    };
  } else if (event.type === "session.message.updated" && event.durable) {
    const inputID = event.data?.inputID;
    const promptIsDurable = Boolean(
      inputID &&
      data.livePrompt?.id === inputID &&
      (data.messages || []).some(
        (message) => message.type === "user" && message.inputID === inputID,
      ),
    );
    if (promptIsDurable) data.livePrompt = null;
    if (inputID && data.pendingPrompts?.[inputID]) {
      const pendingPrompts = { ...data.pendingPrompts };
      delete pendingPrompts[inputID];
      data.pendingPrompts = pendingPrompts;
    }
    data.lastError = null;
    if (
      event.data?.status === "completed" &&
      next.ui.selectedSessionID !== sessionID
    ) {
      next = {
        ...next,
        ui: {
          ...next.ui,
          doneUnreviewed: { ...next.ui.doneUnreviewed, [sessionID]: true },
        },
      };
    }
  } else if (event.type === "session.tool.started") {
    const callID = toolCallID(event);
    if (callID) {
      const current = data.liveTools?.[callID];
      data.liveTools = {
        ...(data.liveTools || {}),
        [callID]: {
          ...current,
          callID,
          sequence: current?.sequence ?? nextLiveSequence(data),
          status: "running",
          name: event.data?.tool_name || event.data?.toolName || current?.name || "tool",
          arguments: event.data?.tool_arguments || event.data?.toolArguments || current?.arguments || "",
          iteration: event.data?.iteration ?? current?.iteration ?? null,
          turnID: event.data?.turnID ?? current?.turnID ?? null,
          inputID: event.data?.inputID ?? current?.inputID ?? null,
          beforeInputID: current?.beforeInputID ?? liveItemBoundary(data, event.data?.turnID, boundaryInputID),
          startedAt: current?.startedAt || event.time || null,
          endedAt: null,
          ok: null,
        },
      };
    }
  } else if (event.type === "session.tool.ended") {
    const callID = toolCallID(event);
    if (callID) {
      const current = data.liveTools?.[callID];
      const name = event.data?.tool_name || event.data?.toolName || current?.name || "tool";
      const outcome = callOutcome({
        toolName: name,
        status: event.data?.ok === false ? "failed" : "completed",
        result: event.data?.result,
      });
      data.liveTools = {
        ...(data.liveTools || {}),
        [callID]: {
          ...current,
          callID,
          sequence: current?.sequence ?? nextLiveSequence(data),
          status: outcome.state,
          name,
          arguments: current?.arguments || "",
          iteration: event.data?.iteration ?? current?.iteration ?? null,
          turnID: event.data?.turnID ?? current?.turnID ?? null,
          inputID: event.data?.inputID ?? current?.inputID ?? null,
          beforeInputID: current?.beforeInputID ?? liveItemBoundary(data, event.data?.turnID, boundaryInputID),
          startedAt: current?.startedAt || null,
          endedAt: event.time || null,
          ok: event.data?.ok ?? null,
          result: event.data?.result ?? current?.result ?? null,
        },
      };
    }
  } else if (event.type === "session.context.updated") {
    data.contextUsage = event.data;
  }
  return {
    ...next,
    sessionData: { ...next.sessionData, [sessionID]: data },
  };
}
