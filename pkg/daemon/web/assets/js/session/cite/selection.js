// What is selected in a reply, as text to quote, and where that text is on screen.
import { bareText } from "../../lib/citations.js";

const REPLIES = ".turn--assistant .markdown";
const BLOCKS = "address, article, blockquote, dd, div, dl, dt, figure, h1, h2, h3, h4, h5, h6, hr, li, ol, p, pre, section, table, tr, ul";
// A file name in a reply is a button. Its text is part of the reply.
const SKIPPED = "button:not(.chat-file-reference), input, textarea, select, svg, script, style, [hidden], [aria-hidden=true]";
const MATH = ".katex-display, .katex:not(.katex-display .katex)";
const TEX = "annotation[encoding='application/x-tex']";
const GAP = 6;
const MARGIN = 8;
// The first button lands under a mouse that lets go there.
const INSET = { x: 18, y: 16 };

/** The quote in `selection`, or null. A selection that runs over several replies counts for the first. */
export function selectedQuote(viewport, selection) {
  if (!viewport || !selection || selection.isCollapsed || !selection.rangeCount) return null;
  const whole = selection.getRangeAt(0);
  if (!viewport.contains(whole.commonAncestorContainer) && !whole.intersectsNode(viewport)) return null;
  for (const reply of viewport.querySelectorAll(REPLIES)) {
    if (!whole.intersectsNode(reply)) continue;
    const range = clamp(whole, reply);
    const text = rangeText(range);
    if (text) return { text, range, source: reply.closest("[data-timeline-key]")?.dataset.timelineKey || null };
  }
  return null;
}

function clamp(whole, reply) {
  const range = whole.cloneRange();
  if (!reply.contains(range.startContainer)) range.setStart(reply, 0);
  if (!reply.contains(range.endContainer)) range.setEnd(reply, reply.childNodes.length);
  // Half a formula has no source, so it is taken whole.
  const formula = (node) => (node.nodeType === 1 ? node : node.parentElement)?.closest(MATH);
  if (formula(range.startContainer)) range.setStartBefore(formula(range.startContainer));
  if (formula(range.endContainer)) range.setEndAfter(formula(range.endContainer));
  return range;
}

/** The text as it is laid out: a line for each block, code as it is, and formulas as TeX. */
function rangeText(range) {
  let out = "";
  const newline = () => { if (out && !out.endsWith("\n")) out = `${out.trimEnd()}\n`; };
  const visit = (node, code) => {
    if (node.nodeType === 3) {
      const text = code ? node.data : node.data.replace(/\s+/g, " ");
      out += !code && (!out || /\s$/.test(out)) ? text.trimStart() : text;
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    if (node.nodeType === 1) {
      if (node.matches(SKIPPED)) return;
      if (node.matches(".katex-display, .katex")) { out += `$${node.querySelector(TEX)?.textContent.trim() || ""}$`; return; }
      if (node.tagName === "BR") { out += "\n"; return; }
      if (node.matches("td, th") && node.previousElementSibling) out = `${out.trimEnd()} | `;
    }
    const block = node.nodeType === 1 && node.matches(BLOCKS);
    if (block) newline();
    if (node.tagName === "LI") out += "- ";
    for (const child of node.childNodes) visit(child, code || node.tagName === "PRE");
    if (block) newline();
  };
  const inCode = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement)?.closest("pre");
  visit(range.cloneContents(), Boolean(inCode));
  return out.replace(/\n{3,}/g, "\n\n").replace(/^\s*\n|\s+$/g, "");
}

/** Where `quote` stands inside `root`, or null. */
export function quoteRange(root, quote) {
  const wanted = bareText(quote);
  if (!root || !wanted) return null;
  const places = [];
  let text = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // A formula is there twice, and its source once more.
    if (node.parentElement.closest(".katex") && !node.parentElement.closest(TEX)) continue;
    for (const match of node.data.matchAll(/[\p{L}\p{N}]/gu)) {
      for (let unit = 0; unit < match[0].length; unit += 1) places.push([node, match.index]);
      text += match[0];
    }
  }
  const at = text.indexOf(wanted);
  if (at < 0) return null;
  const [first, from] = places[at];
  const [last, to] = places[at + wanted.length - 1];
  const range = document.createRange();
  range.setStart(first, from);
  range.setEnd(last, Math.min(last.length, to + 1));
  return range;
}

let shown = null;

/** Marks one passage. Browsers without custom highlights just show nothing. Returns how to undo it. */
export function highlightQuote(range) {
  if (!globalThis.CSS?.highlights || !globalThis.Highlight || !range) return () => {};
  const mine = new Highlight(range);
  shown = mine;
  CSS.highlights.set("cited", mine);
  return () => { if (shown === mine) CSS.highlights.delete("cited"); };
}

/** A place for a panel of `size`: under the mouse at `point`, or else above `rect`, or below it. `under` tries below first. */
export function panelPosition({ rect, point = null, under = false, size, bounds, screen }) {
  const minX = Math.max(bounds.left, 0) + MARGIN;
  const maxX = Math.max(minX, Math.min(bounds.right, screen.width) - MARGIN - size.width);
  const minY = Math.max(bounds.top, 0) + MARGIN;
  const maxY = Math.max(minY, Math.min(bounds.bottom, screen.height) - MARGIN - size.height);
  const within = (value, low, high) => Math.max(low, Math.min(value, high));
  if (point) {
    // Near the right edge another button would be under the mouse, so it goes below instead.
    const fits = point.x - INSET.x <= maxX;
    const below = point.y + GAP <= maxY ? point.y + GAP : point.y - GAP - size.height;
    return { x: within(point.x - INSET.x, minX, maxX), y: within(fits ? point.y - INSET.y : below, minY, maxY) };
  }
  const above = Math.max(rect.top, bounds.top) - GAP - size.height;
  const below = Math.min(rect.bottom, bounds.bottom) + GAP;
  const up = above >= minY && !(under && below <= maxY);
  return { x: within(rect.left, minX, maxX), y: up ? above : within(below, minY, maxY) };
}
