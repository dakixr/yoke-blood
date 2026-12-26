// Long pastes show as one short label in the prompt. Drafts survive a reload, so the text does too.
const KEY = "byoke:pastes";
const FOLD_LINES = 10;
const FOLD_CHARACTERS = 2000;
const KEPT = 30;

function read() {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || "null");
    if (Array.isArray(value?.items) && Number.isInteger(value.next)) return value;
  } catch { /* Start over. */ }
  return { next: 1, items: [] };
}

/** The label for a long paste, or null when the text should go in as it is. */
export function foldPaste(text) {
  const lines = text.trimEnd().split("\n").length;
  if (lines <= FOLD_LINES && text.length <= FOLD_CHARACTERS) return null;
  const saved = read();
  const known = saved.items.find((item) => item.text === text);
  if (known) return known.label;
  const label = `[Pasted #${saved.next} · ${lines > 1 ? `${lines} lines` : `${text.length} characters`}]`;
  const items = [...saved.items, { label, text }].slice(-KEPT);
  // Without room to keep the text, a label would lose it.
  try { localStorage.setItem(KEY, JSON.stringify({ next: saved.next + 1, items })); } catch { return null; }
  return label;
}

export function expandPastes(text) {
  if (!text.includes("[Pasted #")) return text;
  const items = new Map(read().items.map((item) => [item.label, item.text]));
  return text.replace(/\[Pasted #\d+ · \d+ (?:lines|characters)\]/g, (label) => items.get(label) ?? label);
}

/** The length of the label that ends `before`, so Backspace takes it as one character. */
export function pasteLabelLength(before) {
  const label = before.match(/\[Pasted #\d+ · \d+ (?:lines|characters)\]$/)?.[0];
  return label && read().items.some((item) => item.label === label) ? label.length : 0;
}
