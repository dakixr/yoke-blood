// @ts-check
// Passages of a reply that a prompt quotes. They go out as Markdown quotes, each with its comment
// below, so the model, the terminal and older clients all read the same text.

export const CITATION_CHARACTERS = 8000;
const LABEL_CHARACTERS = 64;

/** @typedef {{ id: string, text: string, comment?: string, source?: string | null }} Citation */

/** The whole prompt. @param {Citation[]} citations @param {string} text */
export function citedPrompt(citations, text) {
  if (!citations?.length) return text;
  const quotes = citations.map(({ text: quoted, comment }) => {
    const lines = quoted.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
    return comment?.trim() ? `${lines}\n\n${comment.trim()}` : lines;
  });
  return [...quotes, ...(text.trim() ? [text] : [])].join("\n\n");
}

/** A prompt as its quotes and the text around them. Lines inside a code fence are never quotes. */
export function promptParts(text) {
  const parts = [];
  let fence = "";
  for (const line of text.split("\n")) {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1] || "";
    const quote = !fence && /^>(?: |$)/.test(line);
    if (!quote && mark) fence = !fence ? mark : mark.startsWith(fence) ? "" : fence;
    const last = parts.at(-1);
    if (last?.quote === quote) last.lines.push(line);
    else parts.push({ quote, lines: [line] });
  }
  return parts
    .map(({ quote, lines }) => ({ quote, text: quote ? lines.map((line) => line.slice(2)).join("\n") : lines.join("\n").replace(/^\n+|\n+$/g, "") }))
    .filter((part) => part.text.trim());
}

/** One short line for a chip. */
export function citationLabel({ text, comment }) {
  const line = [...(comment?.trim() || text).replace(/\s+/g, " ").trim()];
  return line.length > LABEL_CHARACTERS ? `${line.slice(0, LABEL_CHARACTERS).join("").trimEnd()}…` : line.join("");
}

/** Only letters and digits, which are the same in Markdown and on screen. */
export function bareText(text) {
  return text.replace(/\]\([^)\s]*\)/g, "]").replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * The key of the timeline item a quote comes from: the one it was taken from when that still has
 * the text, or else the latest reply that says it, before the item `before` if there is one.
 */
export function citationSource(items, { text, source = null }, before = null) {
  const wanted = bareText(text);
  if (!wanted) return null;
  const says = (item) => {
    if (item.message?.type !== "assistant" && item.kind !== "assistant") return false;
    const written = item.value?.content ?? (item.message?.content || []).filter((part) => part.type === "text").map((part) => part.text || "").join("\n");
    return bareText(written).includes(wanted);
  };
  const known = source && items.find((item) => item.key === source);
  if (known && says(known)) return known.key;
  const end = before ? items.findIndex((item) => item.key === before) : -1;
  return (end < 0 ? items : items.slice(0, end)).findLast(says)?.key ?? null;
}
