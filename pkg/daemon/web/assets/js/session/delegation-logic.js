const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted", "recovered"]);

export function taskIsTerminal(task) {
  return TERMINAL_STATUSES.has(task?.status);
}

export function activeDelegates(entry) {
  const tasks = entry?.activeTasks ?? entry?.tasks ?? [];
  const seen = new Set();
  return tasks.filter((task) => {
    if (!["queued", "running", "waiting"].includes(task?.status) || seen.has(task.taskID)) return false;
    seen.add(task.taskID);
    return true;
  });
}

export function waitingDelegates({ runtime, entry, attention, queue }) {
  if (runtime?.state && runtime.state !== "idle") return [];
  if ((attention?.permissions || 0) + (attention?.questions || 0) > 0) return [];
  if (queue?.items?.length || Number(queue?.total) > 0 || Number(queue?.queued) > 0 || Number(queue?.steering) > 0 || Number(queue?.paused) > 0) return [];
  // Detached work can remain active after its parent stops. It will not
  // report back, so it must not make the parent look as if it is waiting.
  return activeDelegates(entry).filter((task) => !["disposed", "acknowledged"].includes(task.deliveryState));
}

export function firstTitle(...titles) {
  return titles.find((title) => typeof title === "string" && title.trim());
}

export function delegateTitle(task, sessionTitle) {
  return firstTitle(sessionTitle, task?.childSessionTitle, task?.title) || "Untitled delegate";
}

export function waitingDelegateLabel(tasks, sessions) {
  if (!tasks.length) return null;
  const title = delegateTitle(tasks[0], sessions?.[tasks[0].childSessionID]?.title);
  return tasks.length === 1 ? `Waiting for delegate: ${title}` : `Waiting for delegates: ${title} + ${tasks.length - 1} more`;
}

export function taskStatusLabel(task) {
  if (task?.hasPendingQuestion) return "Question needs an answer";
  if (task?.workState === "waiting_for_children" && !taskIsTerminal(task)) return "Waiting for child tasks";
  return ({ queued: "Queued", running: "Running", waiting: "Waiting", completed: "Completed", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted", recovered: "Recovered" })[task?.status] || "Unknown status";
}

export function taskModelLabel(task) {
  return [task?.model?.provider, task?.model?.model, task?.model?.reasoningEffort].filter(Boolean).join(" · ") || "Inherited model";
}

export function taskElapsed(task, now = Date.now()) {
  const start = Date.parse(task?.startedAt || "");
  const end = task?.completedAt ? Date.parse(task.completedAt) : taskIsTerminal(task) ? NaN : now;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "—";
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function taskPreview(task) {
  const text = taskIsTerminal(task) ? task?.summary : task?.progress;
  return typeof text === "string" ? text.replace(/\s+/g, " ").slice(0, 180) : "";
}

export function childTaskIndex(delegation, sessions = {}) {
  const children = {};
  // Sessions name their parent, so children are known before any task list loads.
  for (const session of Object.values(sessions || {})) {
    if (session.parentSessionID) children[session.id] = { childSessionID: session.id, parentSessionID: session.parentSessionID, startedAt: "" };
  }
  for (const entry of Object.values(delegation || {})) {
    for (const task of [...(entry.tasks || []), ...(entry.activeTasks || []), ...(entry.parent ? [entry.parent] : [])]) {
      if (!task?.childSessionID) continue;
      const prior = children[task.childSessionID];
      if (!prior || String(task.startedAt).localeCompare(String(prior.startedAt)) >= 0) children[task.childSessionID] = task;
    }
  }
  return children;
}

export function isDelegatedSession(sessionID, childTasks = {}) {
  return typeof sessionID === "string" && Object.hasOwn(childTasks, sessionID);
}

export function sidebarSelectedSessionID(sessionID, childTasks = {}) {
  const visited = new Set();
  while (typeof sessionID === "string" && sessionID) {
    if (!isDelegatedSession(sessionID, childTasks)) return sessionID;
    if (visited.has(sessionID)) return null;
    visited.add(sessionID);
    sessionID = childTasks[sessionID]?.parentSessionID;
  }
  return null;
}
