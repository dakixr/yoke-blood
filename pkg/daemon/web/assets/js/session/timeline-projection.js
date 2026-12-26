// @ts-check

import { assistantMetadataMessageIDs, effectiveAssistantPhase, projectedMessageText } from "../lib/messages.js";
import { liveItemBoundary } from "../state/pending-submissions.js";
import { formatTurnSummary } from "./turn-summary.js";

const HIDDEN_CONTROLS = new Set(["delegate_lifecycle", "command_completion"]);
const EMPTY_MESSAGES = [];
const savedWindows = new WeakMap();
const messageItems = new WeakMap();
const decoratedItems = new WeakMap();
const projections = new WeakMap();

function savedInputOwners(messages) {
  const owners = new Map();
  let owner = null;
  let prefix = [];
  for (const message of messages) {
    if (message.type === "user") {
      owner = message.inputID || null;
      prefix = [];
    } else if (message.inputID) {
      // A bounded page can omit the user and contain only a terminal input ID.
      // Recover that page's leading output, but never cross a user boundary.
      if (!owner) for (const previous of prefix) owners.set(previous, message.inputID);
      prefix = [];
      owner = message.inputID;
    }
    if (owner) owners.set(message, owner);
    else prefix.push(message);
    if (message.type === "control" && message.control === "interrupted") {
      owner = null;
      prefix = [];
    }
  }
  return owners;
}

function savedWindow(messages) {
  let window = savedWindows.get(messages);
  if (window) return window;
  const calls = new Map();
  const results = new Map();
  const savedIDs = new Set();
  const represented = new Set();
  const outputInputs = new Set();
  const rows = new Map();
  const inputOwners = savedInputOwners(messages);
  for (const message of messages) {
    const inputID = inputOwners.get(message);
    const projected = inputID && !message.inputID ? { ...message, inputID } : message;
    savedIDs.add(message.id);
    if (message.type === "user") represented.add(message.inputID);
    if (message.type === "assistant" && inputID) outputInputs.add(inputID);
    if (message.type === "tool" && message.callID) results.set(message.callID, message);
    for (const call of message.toolCalls || []) calls.set(call.id, call.name);
    // Virtualizing an entire batch still mounts every call in that batch.
    // Split browser rows only. The canonical message stays unchanged.
    if (message.type === "assistant" && message.toolCalls?.length > 1) {
      const parts = [];
      if (projectedMessageText(message).trim() || (message.content || []).some((part) => part.type === "image")) {
        parts.push({ ...projected, phase: effectiveAssistantPhase(message), toolCalls: [], turnSummary: null });
      }
      message.toolCalls.forEach((call, index) => parts.push({
        ...projected, content: [], toolCalls: [call],
        turnSummary: index === message.toolCalls.length - 1 ? message.turnSummary : null,
        timelineKey: `message:${message.id}:tool:${call.id}`,
      }));
      rows.set(message, parts);
    } else rows.set(message, [projected]);
  }
  window = { calls, results, savedIDs, represented, outputInputs, rows, inputOwners };
  savedWindows.set(messages, window);
  return window;
}

function promptMessage(input) {
  const prompt = input.prompt || {};
  return {
    id: input.id,
    type: "user",
    inputID: input.id,
    timeCreated: input.serverTimeCreated || input.timeCreated,
    notification: input.notification || null,
    content: [
      ...(prompt.text ? [{ type: "text", text: prompt.text }] : []),
      ...(prompt.attachments || []).map((attachment) => ({ type: "image", name: attachment.name, uri: attachment.uri })),
    ],
  };
}

function userKey(message) {
  return `input:${message.inputID || message.id}`;
}

function messageItem(message, submission = null, persisted = false) {
  const previous = messageItems.get(message);
  if (previous?.submission === submission && previous.persisted === persisted) return previous;
  const item = {
    kind: "message", key: message.type === "user" ? userKey(message) : message.timelineKey || `message:${message.id}`,
    sourceMessageID: message.id, message, submission, persisted,
  };
  messageItems.set(message, item);
  return item;
}

function orderedLiveItems(data, calls, results, savedIDs) {
  const unloadedInputs = new Set(data.unloadedInputIDs || []);
  return [
    ...Object.values(data.liveAssistants || {}).filter((value) => value.content && !savedIDs.has(value.entryID) && !unloadedInputs.has(value.inputID))
      .map((value) => ({ kind: "assistant", key: value.entryID ? `message:${value.entryID}` : `assistant:${value.id}`, value, time: value.timeCreated })),
    ...Object.values(data.liveTools || {}).filter((value) => !calls.has(value.callID) && !results.has(value.callID) && !unloadedInputs.has(value.inputID))
      .map((value) => ({ kind: "tool", key: `tool:${value.callID}`, value, time: value.startedAt })),
  ].sort((left, right) => {
    const leftSequence = Number.isFinite(left.value.sequence) ? left.value.sequence : Infinity;
    const rightSequence = Number.isFinite(right.value.sequence) ? right.value.sequence : Infinity;
    if (leftSequence !== rightSequence) return leftSequence < rightSequence ? -1 : 1;
    const leftTime = Date.parse(left.time || ""), rightTime = Date.parse(right.time || "");
    const leftOrder = Number.isFinite(leftTime) ? leftTime : Infinity;
    const rightOrder = Number.isFinite(rightTime) ? rightTime : Infinity;
    if (leftOrder !== rightOrder) return leftOrder < rightOrder ? -1 : 1;
    return left.key.localeCompare(right.key);
  });
}

function isUser(item) {
  return item.kind === "message" && item.message.type === "user";
}

function isInterruption(item) {
  return item.kind === "message" && item.message.type === "control" && item.message.control === "interrupted";
}

function inputPosition(items, inputID) {
  return inputID ? items.findIndex((item) => isUser(item) && item.message.inputID === inputID) : -1;
}

function endOfInput(items, start) {
  let end = start + 1;
  while (end < items.length && !isUser(items[end])) {
    if (isInterruption(items[end])) break;
    end += 1;
  }
  return end;
}

function beforeInput(items, index) {
  // An interruption marker closes the old turn. Late old output belongs above it.
  let previous = index - 1;
  while (previous >= 0 && !isUser(items[previous])) {
    if (isInterruption(items[previous])) return previous;
    previous -= 1;
  }
  return index;
}

function livePosition(items, item, data) {
  const owner = inputPosition(items, item.value.inputID);
  const firstOutput = owner >= 0 ? owner + 1 : items.findIndex((entry) =>
    entry.kind === "message" && !isUser(entry) && item.value.inputID && entry.message.inputID === item.value.inputID);
  if (firstOutput >= 0) {
    const end = endOfInput(items, firstOutput - 1);
    const time = Date.parse(item.time || "");
    // A live row can outlast its saved history page. Append-only history order
    // stays intact; merge the retained row only within its exact input section.
    if (Number.isFinite(time)) {
      for (let index = firstOutput; index < end; index += 1) {
        const message = items[index].message;
        if (message?.inputID === item.value.inputID && Date.parse(message.timeCreated || "") > time) return index;
      }
    }
    return end;
  }
  const anchor = item.value.beforeInputID || liveItemBoundary(data, item.value.turnID, item.value.inputID);
  const boundary = inputPosition(items, anchor);
  if (boundary >= 0) return beforeInput(items, boundary);
  const live = data.livePrompt;
  const liveIndex = inputPosition(items, live?.id);
  if (liveIndex >= 0 && !item.value.inputID && (!live.sequence || item.value.sequence <= live.sequence)) return liveIndex;
  if (!item.value.inputID && !item.value.turnID && liveIndex < 0) {
    const pendingIndex = items.findIndex((entry) => isUser(entry) && entry.submission);
    if (pendingIndex >= 0) return beforeInput(items, pendingIndex);
  }
  return items.length;
}

function activityPosition(items, runtime, data) {
  const retiring = items.find((item) => item.value?.beforeInputID && (
    runtime?.inputID ? item.value.inputID === runtime.inputID
      : runtime?.turnID != null && item.value.turnID === runtime.turnID
  ));
  const boundary = liveItemBoundary(data, runtime?.turnID, runtime?.inputID) || retiring?.value.beforeInputID;
  let index = inputPosition(items, boundary);
  if (index < 0) index = items.findIndex((item) => isUser(item) && item.submission?.steering && (
    (runtime?.inputID ? item.submission.previousInputID === runtime.inputID
      : runtime?.turnID != null && item.submission.previousTurnID === runtime.turnID) ||
    (!runtime?.inputID && !item.submission.previousTurnID && ["sending", "accepted", "reserved", "checking"].includes(item.submission.status))
  ));
  if (index >= 0 && items[index].message.inputID !== runtime?.inputID) return beforeInput(items, index);
  const owner = inputPosition(items, runtime?.inputID);
  return owner >= 0 ? endOfInput(items, owner) : items.length;
}

function asMessage(item) {
  if (item.kind === "message") return item.message;
  if (item.kind === "assistant") return {
    id: item.value.id, type: "assistant", content: [{ type: "text", text: item.value.content }],
  };
  if (item.kind === "tool") return { id: item.key, type: "assistant", content: [], toolCalls: [{ id: item.value.callID }] };
  return { id: item.key, type: "control" };
}

function containsTools(item) {
  return item.kind === "tool" || (item.kind === "message" && (item.message.type === "tool" || Boolean(item.message.toolCalls?.length)));
}

function toolOnly(item) {
  return item.kind === "tool" || item.message?.type === "tool" || (containsTools(item) && !projectedMessageText(item.message).trim() &&
    !(item.message.content || []).some((part) => part.type === "image"));
}

/** A turn can end without a word, as after a delegate's result. An empty row would only push the others apart. */
function blankAnswer(message) {
  return message.type === "assistant" && !message.toolCalls?.length && !projectedMessageText(message).trim() &&
    !(message.content || []).some((part) => part.type === "image");
}

function appliedInput(item) {
  return item.lifecycle?.saved || item.lifecycle?.execution || item.lifecycle?.outcome === "settled" ||
    ["active", "settled"].includes(item.status);
}

/** Build the one ordered sequence used by layout, labels, tools, and timers. */
export function projectTimeline(data = {}, runtime = null, activity = null) {
  const messages = data.messages || EMPTY_MESSAGES;
  const dependencies = [data.pendingSubmissions, data.failedPrompts, data.livePrompt, data.liveAssistants,
    data.liveTools, data.unloadedInputIDs, data.turnBoundaries, data.messageCursor, data.historyTruncated, data.hasNewerMessages,
    runtime?.turnID, runtime?.inputID, runtime?.state, runtime?.startedAt, activity];
  const previous = projections.get(messages);
  if (previous && dependencies.every((value, index) => value === previous.dependencies[index])) return previous.value;
  const saved = savedWindow(messages);
  const submissions = data.pendingSubmissions || {};
  const { calls, results, represented } = saved;
  const liveItems = data.hasNewerMessages ? [] : orderedLiveItems(data, calls, results, saved.savedIDs);
  const outputInputs = new Set([
    ...saved.outputInputs, runtime?.inputID,
    ...liveItems.map((item) => item.value.inputID),
  ].filter(Boolean));
  const boundaryInputs = new Set(liveItems.map((item) => item.value.beforeInputID).filter(Boolean));
  const runtimeBoundary = liveItemBoundary(data, runtime?.turnID, runtime?.inputID);
  if (runtimeBoundary) boundaryInputs.add(runtimeBoundary);
  const pending = Object.values(submissions).filter((item) => (!data.hasNewerMessages || saved.outputInputs.has(item.id)) && item.prompt && !item.internal && !item.prompt.continuation &&
    (!appliedInput(item) || outputInputs.has(item.id)) && !represented.has(item.id));
  // Retained recovery records are not new inputs. An older prompt outside the
  // window must not be appended beneath another input's saved or live output.
  const livePrompt = (data.hasNewerMessages && !saved.outputInputs.has(data.livePrompt?.id)) ||
    (outputInputs.size && !outputInputs.has(data.livePrompt?.id) && !boundaryInputs.has(data.livePrompt?.id) && !data.livePrompt?.optimistic)
    ? null : data.livePrompt;
  const localOwners = new Map(pending.map((item) => [item.id, item]));
  if (livePrompt?.prompt && !livePrompt.internal && !livePrompt.prompt.continuation && !represented.has(livePrompt.id)) {
    localOwners.set(livePrompt.id, livePrompt);
  }
  const items = [];
  const inserted = new Set();
  for (const message of messages) {
    const input = submissions[message.inputID];
    const owner = localOwners.get(saved.inputOwners.get(message));
    if (message.type !== "user" && owner && !inserted.has(owner.id)) {
      items.push(messageItem(promptMessage(owner), submissions[owner.id] || null));
      inserted.add(owner.id);
    }
    const hidden = message.type === "control" && (
      HIDDEN_CONTROLS.has(message.control) || (message.control === "control" && !message.text)
    );
    const foldedTool = message.type === "tool" && calls.has(message.callID);
    if (hidden || foldedTool || blankAnswer(message)) {
      if (formatTurnSummary(message.turnSummary)) items.push({ kind: "summary", key: `summary:${message.id}`, summary: message.turnSummary });
      continue;
    }
    for (const row of saved.rows.get(message)) items.push(messageItem(row, message.type === "user" ? input || null : null, true));
  }
  for (const input of data.hasNewerMessages ? [] : data.failedPrompts || []) {
    if (input.prompt && !input.internal && !input.prompt.continuation && !represented.has(input.id)) items.push(messageItem(promptMessage(input)));
  }
  const live = livePrompt;
  if (live && !live.internal && !live.prompt?.continuation && !submissions[live.id] && !represented.has(live.id) &&
    !inserted.has(live.id) && !(data.unloadedInputIDs || []).includes(live.id)) {
    if (live.prompt) items.push(messageItem(promptMessage(live)));
    else items.push({ kind: "loading", key: `loading:${live.id}` });
  }
  for (const input of pending) {
    if (!inserted.has(input.id)) items.push(messageItem(promptMessage(input), input));
  }
  const liveBuckets = new Map();
  for (const item of liveItems) {
    const index = livePosition(items, item, data);
    if (!liveBuckets.has(index)) liveBuckets.set(index, []);
    liveBuckets.get(index).push(item);
  }
  const ordered = [];
  for (let index = 0; index <= items.length; index += 1) {
    ordered.push(...(liveBuckets.get(index) || []));
    if (index < items.length) ordered.push(items[index]);
  }
  if (activity && !data.hasNewerMessages && !(data.unloadedInputIDs || []).includes(runtime?.inputID)) {
    const index = activityPosition(ordered, runtime, data);
    ordered.splice(index, 0, { kind: "activity", key: `activity:${runtime?.turnID ?? "waiting"}`, runtime, activity });
  }
  if ((data.messageCursor || data.historyTruncated) && ordered.length && !isUser(ordered[0])) {
    ordered.unshift({ kind: "partial", key: "history:partial" });
  }
  const metadata = assistantMetadataMessageIDs(ordered.map(asMessage));
  for (let index = 0; index < ordered.length; index += 1) {
    const item = ordered[index], next = ordered[index + 1];
    const showAssistantMetadata = metadata.has(asMessage(item).id) && Boolean(projectedMessageText(asMessage(item)).trim());
    const compact = Boolean(next && containsTools(item) && toolOnly(next) && !formatTurnSummary(item.message?.turnSummary));
    const batchSpacing = item.message && next?.message?.timelineKey && item.sourceMessageID === next.sourceMessageID
      ? toolOnly(item) ? 0 : 6 : null;
    let variants = decoratedItems.get(item);
    if (!variants) decoratedItems.set(item, variants = new Map());
    const key = `${showAssistantMetadata}:${compact}:${batchSpacing}`;
    if (!variants.has(key)) variants.set(key, { ...item, showAssistantMetadata, compact, batchSpacing });
    ordered[index] = variants.get(key);
  }
  const value = { items: ordered, toolNames: calls, toolResults: results };
  projections.set(messages, { dependencies, value });
  return value;
}
