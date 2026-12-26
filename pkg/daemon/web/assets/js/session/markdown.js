import { Marked, Renderer } from "../../vendor/marked.esm.js";
import DOMPurify from "../../vendor/purify.es.mjs";
import { fileReferencePath } from "./file-reference-path.js";
import { mathExtension } from "./markdown/math.js";

export { renderMarkdownMath } from "./markdown/math.js";

const plainMarkdown = new Marked({ gfm: true, breaks: false }, mathExtension);
const chatMarkdown = new Marked({ gfm: true, breaks: false, renderer: {
  link(token) {
    this.inLink = true;
    try {
      const path = fileReferencePath(token.href, true);
      return path ? fileButton(path, this.parser.parseInline(token.tokens)) : Renderer.prototype.link.call(this, token);
    } finally { this.inLink = false; }
  },
  codespan(token) {
    const path = !this.inLink && fileReferencePath(token.text);
    return path ? fileButton(path, `<code>${escapeHTML(token.text)}</code>`) : false;
  },
} }, mathExtension);

// Passed with each call, the rules would be worked out again every time. Outside a browser DOMPurify has neither.
DOMPurify.setConfig?.({
  USE_PROFILES: { html: true },
  FORBID_TAGS: ["style", "iframe", "object", "embed", "form"],
  FORBID_ATTR: ["style", "onerror", "onload"],
});
DOMPurify.addHook?.("afterSanitizeAttributes", (node) => {
  if (node.nodeName === "A" && /^(?:https?:\/\/|\/\/)/i.test(node.getAttribute("href") || "")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

function fileButton(path, label) {
  return `<button type="button" class="chat-file-reference" data-file-reference="${escapeHTML(path)}" aria-expanded="false">${label}</button>`;
}

function escapeHTML(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Coming back to a session shows the same text again. Parsing and sanitizing are the slow part.
const rendered = new Map();
const RENDERED_CHARACTERS = 4_000_000;
let renderedCharacters = 0;

export function markdownHTML(text, options = {}) {
  const key = `${options.fileActions ? "f" : "p"}${text || ""}`;
  let html = rendered.get(key);
  if (html === undefined) {
    html = sanitizedHTML(text, options);
    renderedCharacters += key.length + html.length;
  }
  // Most recently used last, so the oldest go first.
  rendered.delete(key);
  rendered.set(key, html);
  while (renderedCharacters > RENDERED_CHARACTERS && rendered.size > 1) {
    const [oldest, value] = rendered.entries().next().value;
    rendered.delete(oldest);
    renderedCharacters -= oldest.length + value.length;
  }
  return html;
}

function sanitizedHTML(text, { fileActions = false } = {}) {
  return DOMPurify.sanitize((fileActions ? chatMarkdown : plainMarkdown).parse(text || ""));
}
