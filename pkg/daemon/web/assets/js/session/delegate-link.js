import { html, useEffect, useMemo, useState } from "../../vendor/htm-preact.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { delegateTitle, taskElapsed, taskIsTerminal, taskModelLabel, taskPreview, taskStatusLabel } from "./delegation-logic.js";

const TASK_STATUSES = new Set(["queued", "running", "waiting", "completed", "failed", "cancelled", "interrupted", "recovered"]);

export function delegateTaskFromResult(sessionID, toolName, status, rawResult) {
  if (String(toolName || "").split(/[.:/]/).at(-1) !== "delegate_task") return null;
  if (!["completed", "ok", "success"].includes(status)) return null;
  let result = rawResult;
  if (typeof result === "string") {
    try { result = JSON.parse(result); } catch { return null; }
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  if (![result.taskID, result.childSessionID].every(validID) || result.childSessionID === sessionID) return null;
  const { taskID, childSessionID, title, status: state, selection: model } = result;
  return { taskID, childSessionID, parentSessionID: sessionID, title, status: state, model };
}

function validID(value) {
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) return false;
  try { encodeURIComponent(value); return true; } catch { return false; }
}

function navigate(event, id) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  void controller.selectSession(id);
}

/** `session_create` starts an independent session, which has no task to follow. */
function createdSession(sessionID, toolName, status, result) {
  if (toolName !== "session_create" || !["completed", "ok", "success"].includes(status)) return null;
  let value = result;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { return null; } }
  if (!validID(value?.sessionID) || value.sessionID === sessionID) return null;
  return { id: value.sessionID, title: value.title || "New session", model: taskModelLabel({ model: value.selection }) };
}

export function DelegateLink({ sessionID, toolName, status, result }) {
  const original = useMemo(
    () => delegateTaskFromResult(sessionID, toolName, status, result),
    [sessionID, toolName, status, result],
  );
  const current = useStore((state) => {
    if (!original) return null;
    const entry = state.delegation[sessionID];
    const childTask = state.delegation[original.childSessionID]?.parent;
    const tasks = [...(entry?.activeTasks || []), ...(entry?.tasks || []), childTask];
    // Follow-up tasks reuse a child session. Only this exact task may update its link.
    return tasks.find((task) => task?.taskID === original.taskID
      && task.parentSessionID === sessionID
      && task.childSessionID === original.childSessionID) || null;
  });
  const task = original ? { ...original, ...current } : null;
  const sessionTitle = useStore((state) => state.sessions?.[original?.childSessionID]?.title);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!task || taskIsTerminal(task) || !Number.isFinite(Date.parse(task.startedAt || ""))) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [original?.taskID, task?.status, task?.startedAt]);
  if (!task) {
    const created = createdSession(sessionID, toolName, status, result);
    return created ? html`<a class="delegate-link" href=${`/session/${encodeURIComponent(created.id)}`} onClick=${(event) => navigate(event, created.id)}>
      <span class="delegate-link__glyph" aria-hidden="true">↗</span>
      <span class="delegate-link__title">${created.title}</span>
      <span class="delegate-link__meta"><span class="delegate-link__model">${created.model}</span></span>
    </a>` : null;
  }
  const title = delegateTitle(task, sessionTitle);
  const taskStatus = TASK_STATUSES.has(task.status) ? task.status : "unknown";
  const elapsed = taskElapsed(task, now);
  const progress = !taskIsTerminal(task) ? taskPreview(task) : "";
  return html`<a class=${`delegate-link delegate-link--${taskStatus}`} href=${`/session/${encodeURIComponent(original.childSessionID)}`} data-task-id=${original.taskID} onClick=${(event) => navigate(event, original.childSessionID)} aria-label=${`Open delegated session: ${title}`}>
    <span class="delegate-link__glyph" aria-hidden="true">↗</span>
    <span class="delegate-link__title">${title}</span>
    <span class="delegate-link__meta">
      <span class="delegate-link__model">${taskModelLabel(task)}</span>
      <span class="delegate-link__status">${taskStatusLabel(task)}</span>
      ${elapsed !== "—" ? html`<span class="delegate-link__elapsed">${elapsed}</span>` : null}
    </span>
    ${progress ? html`<span class="delegate-link__progress">${progress}</span>` : null}
  </a>`;
}
