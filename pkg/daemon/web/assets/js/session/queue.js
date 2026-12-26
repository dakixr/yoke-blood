import { html, useEffect, useState } from "../../vendor/htm-preact.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { MessageImages } from "./image-preview.js";

export function QueueEditor({ sessionID, queue, unavailable = false }) {
  const recovering = useStore((state) => Boolean(state.sessionData[sessionID]?.queueRecoveryPending));
  const connected = useStore((state) => state.connection.current);
  const pending = useStore((state) => state.sessionData[sessionID]?.pendingSubmissions || {});
  const items = (queue?.items || []).filter((item) => item.notification !== "delegate_completion");
  const recovery = queue?.recovery;
  if (!items.length && !recovery) return null;
  const held = Boolean(queue.held && !recovery && items.length);
  const visibleQueue = { ...queue, items };
  return html`<section class="queue-editor" aria-label="Pending work">
    <div class="queue-editor__heading"><span>${held ? "Queue held" : "Pending work"}</span>${held ? html`<button disabled=${unavailable || !connected} onClick=${() => controller.queue.resume(sessionID)}>Resume queue</button>` : null}<span class="muted" title=${`Queue revision ${queue.revision}`}>${items.length} pending</span></div>
    ${recovery ? html`<div class="queue-item__body" role="alert">
      <p>Recovery required. Interrupted command outcomes may be unknown. Check external effects before sending a new instruction. Saved queued work is paused.</p>
      <button disabled=${unavailable || !connected || recovering} onClick=${() => controller.queue.recover(sessionID, recovery.id)}>Acknowledge and resume queue</button>
    </div>` : null}
    <div class="queue-editor__items">
      ${items.map((item, index) => html`<${QueueItem} key=${item.id} sessionID=${sessionID} queue=${visibleQueue} item=${item} index=${index} unavailable=${unavailable} collapsed=${Boolean(pending[item.id])} />`)}
    </div>
  </section>`;
}

function QueueItem({ sessionID, queue, item, index, unavailable, collapsed = false }) {
  const [text, setText] = useState(item.prompt?.text || "");
  useEffect(() => setText(item.prompt?.text || ""), [item.id, item.prompt?.text]);
  const save = () => controller.queue.edit(sessionID, [{ op: "update", id: item.id, prompt: { ...item.prompt, text } }]);
  const moveUp = () => index > 0 && controller.queue.edit(sessionID, [{ op: "moveBefore", id: item.id, beforeID: queue.items[index - 1].id }]);
  const moveDown = () => index < queue.items.length - 1 && controller.queue.edit(sessionID, [{ op: "moveAfter", id: item.id, afterID: queue.items[index + 1].id }]);
  const editor = html`<div class=${`queue-item ${item.paused ? "is-paused" : ""}`}>
    <div class="queue-item__index">${index + 1}</div>
    <div class="queue-item__body">
      <textarea rows="1" value=${text} readOnly=${unavailable} aria-label="Queued prompt" onInput=${(event) => setText(event.currentTarget.value)} onBlur=${() => !unavailable && text !== item.prompt?.text && save()}></textarea>
      <${MessageImages} images=${item.prompt?.attachments || []} sessionID=${sessionID} />
      <div class="queue-item__controls">
        <select value=${item.delivery} disabled=${unavailable} aria-label="Queue delivery" onChange=${(event) => controller.queue.edit(sessionID, [{ op: "setDelivery", id: item.id, delivery: event.currentTarget.value }])}>
          <option value="steer">Steer now</option><option value="queue">Queue next</option>
        </select>
        <button disabled=${unavailable} onClick=${() => controller.queue.edit(sessionID, [{ op: "setPaused", id: item.id, paused: !item.paused }])}>${item.paused ? "Resume" : "Pause"}</button>
        <button disabled=${unavailable || index === 0} title="Move to start" onClick=${() => controller.queue.edit(sessionID, [{ op: "moveToStart", id: item.id }])}>To start</button>
        <button disabled=${unavailable || index === 0} aria-label="Move up" title="Move up" onClick=${moveUp}>↑</button>
        <button disabled=${unavailable || index === queue.items.length - 1} aria-label="Move down" title="Move down" onClick=${moveDown}>↓</button>
        <button class="danger-text" onClick=${() => controller.queue.edit(sessionID, [{ op: "remove", id: item.id }])}>Remove</button>
      </div>
    </div>
  </div>`;
  return collapsed ? html`<details><summary>${item.delivery === "queue" ? "Manage queued prompt" : "Manage pending steer"}</summary>${editor}</details>` : editor;
}
