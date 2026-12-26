import { effectiveAssistantPhase, projectedMessageText } from "../lib/messages.js";
import { parseShellRun } from "./shell-run.js";

/** Whether an item is a prompt or a final answer. */
export function isExchange(item) {
  const message = item?.message;
  if (item?.kind !== "message" || !item.persisted) return false;
  const text = projectedMessageText(message);
  if (message.type === "user") return !message.notification && !parseShellRun(text);
  return message.type === "assistant" && !message.toolCalls?.length && effectiveAssistantPhase(message) !== "commentary" && Boolean(text.trim());
}

/** Keys of the items the conversation can go back to. It already ends after its last answer. */
export function rewindStops(items, messages) {
  const last = messages.at(-1)?.id;
  return items.filter((item) => isExchange(item) && !(item.message.type === "assistant" && item.message.id === last)).map((item) => item.key);
}

/** The stop that a key moves to, or null when the key does something else. */
export function rewindMove(key, index, count) {
  const last = count - 1;
  const to = {
    ArrowUp: index - 1, k: index - 1, ArrowDown: index + 1, j: index + 1,
    PageUp: index - 5, PageDown: index + 5, Home: 0, g: 0, End: last, G: last,
  }[key];
  return to === undefined ? null : Math.max(0, Math.min(last, to));
}
