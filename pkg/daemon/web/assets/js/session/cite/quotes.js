import { html, useState } from "../../../vendor/htm-preact.js";
import { Icon } from "../../components/icons.js";
import { citationLabel, promptParts } from "../../lib/citations.js";
import { sendPrompt, showCitation } from "./bridge.js";
import { CommentBox } from "./comment-box.js";
import { updateCitation } from "./toolbar.js";

/** The quotes of the prompt being written. */
export function CitationChips({ sessionID, citations = [], disabled = false, onRemove }) {
  const [editing, setEditing] = useState(null);
  if (!citations.length) return null;
  const item = editing && citations.find((citation) => citation.id === editing.id);
  const finish = (comment, send = false) => {
    if (comment !== null) updateCitation(sessionID, editing.id, comment);
    setEditing(null);
    if (send) sendPrompt.call();
    else document.querySelector("textarea.composer-input")?.focus({ preventScroll: true });
  };
  return html`<div class="citation-chips" role="list" aria-label="Quotes">
    ${citations.map((citation) => html`<div key=${citation.id} class="citation-chip" role="listitem">
      <button type="button" class="citation-chip__label" title=${citation.text} aria-label=${`Show quote: ${citationLabel({ text: citation.text })}`} onClick=${() => showCitation.call(citation)}><${Icon} name="quote" size=${14} /><span>${citationLabel(citation)}</span></button>
      <button type="button" class="citation-chip__action" title=${citation.comment ? "Edit comment" : "Add a comment"} aria-label=${citation.comment ? "Edit comment" : "Add a comment"} disabled=${disabled}
        onClick=${(event) => setEditing({ id: citation.id, rect: event.currentTarget.closest(".citation-chip").getBoundingClientRect() })}><${Icon} name="pencil" size=${13} /></button>
      <button type="button" class="citation-chip__action" title="Remove quote" aria-label="Remove quote" disabled=${disabled} onClick=${() => onRemove(citation.id)}><${Icon} name="close" size=${13} /></button>
    </div>`)}
    ${item ? html`<${CommentBox} key=${item.id} comment=${item.comment} rect=${editing.rect}
      bounds=${() => ({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight })}
      onSave=${(comment) => finish(comment)} onSend=${(comment) => finish(comment, true)} onClose=${() => finish(null)} />` : null}
  </div>`;
}

/** The text of a sent prompt. A quote is a card that leads to where it was said. */
export function PromptText({ text }) {
  if (!/^>/m.test(text)) return html`<div class="plain-text">${text}</div>`;
  return promptParts(text).map((part, index) => part.quote
    ? html`<button key=${index} type="button" class="quote-card" title="Show where this was said" onClick=${(event) => showCitation.call({ text: part.text }, event.currentTarget.closest("[data-timeline-key]")?.dataset.timelineKey)}><span>${part.text}</span></button>`
    : html`<div key=${index} class="plain-text">${part.text}</div>`);
}
