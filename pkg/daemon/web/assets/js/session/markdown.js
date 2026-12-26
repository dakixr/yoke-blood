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

// Outside a browser DOMPurify has no hooks.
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

export function markdownHTML(text, { fileActions = false } = {}) {
  return DOMPurify.sanitize((fileActions ? chatMarkdown : plainMarkdown).parse(text || ""), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "iframe", "object", "embed", "form"],
    FORBID_ATTR: ["style", "onerror", "onload"],
  });
}
