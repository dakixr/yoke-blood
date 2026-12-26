import { html, useState } from "../../vendor/htm-preact.js";
import { controller } from "../state/controller.js";

export function HumanInput({ sessionID, permissions = [] }) {
  if (!permissions.length) return null;
  const count = permissions.length;
  return html`<section class="human-input" aria-live="polite">
    <div class="human-input__heading"><strong>Required actions</strong><span>${count} remaining</span></div>
    ${permissions.map((request) => html`<${PermissionRequest} key=${request.id} sessionID=${sessionID} request=${request} />`)}
  </section>`;
}

function PermissionRequest({ sessionID, request }) {
  const [message, setMessage] = useState("");
  return html`<div class="attention-panel">
    <div class="attention-panel__eyebrow">Permission required</div>
    <div class="attention-panel__title">${request.permission}</div>
    <div class="attention-panel__text">${request.message}</div>
    <input value=${message} placeholder="Optional reply" aria-label="Optional permission reply" onInput=${(event) => setMessage(event.currentTarget.value)} />
    <div class="attention-panel__actions">
      <button class="primary small" onClick=${() => controller.requests.replyPermission(sessionID, request.id, "allow", message)}>Allow</button>
      <button onClick=${() => controller.requests.replyPermission(sessionID, request.id, "deny", message)}>Deny</button>
    </div>
  </div>`;
}
