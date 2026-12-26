import { html, useEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";
import { controller } from "../state/controller.js";

const POLL_MS = 2500;
const path = (id) => "/api/v1/session/" + encodeURIComponent(id);
const report = (error) => controller.notice(error?.message || String(error));

const LABELS = {
  running: "Running",
  waiting_for_children: "Waiting for child tasks",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  recovered: "Recovered",
};

export const isActive = (task) => ["running", "waiting_for_children"].includes(task?.status);

export function statusLabel(task) {
  if (task.permissionPending) return "Needs permission";
  if (task.questionPending) return "Question needs an answer";
  return LABELS[task.status] || "Unknown status";
}

export function modelLabel(task) {
  const { provider, model, reasoningEffort } = task.selection || {};
  return [provider, model, reasoningEffort].filter(Boolean).join(" · ") || "Default model";
}

/** Empty when a finished task predates recorded completion times. */
export function elapsed(task, now) {
  const start = Date.parse(task.createdAt || "");
  const end = isActive(task) ? now : Date.parse(task.completedAt || "");
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function useClock(live) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (!live) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return now;
}

/** A delegate_task result in the conversation. Follows the task until it finishes. */
export function DelegateLink({ sessionID, receipt }) {
  const [task, setTask] = useState({ ...receipt, status: receipt.status || "running" });
  const live = isActive(task);
  const now = useClock(live && Boolean(task.createdAt));
  useEffect(() => {
    if (!live) return undefined;
    let current = true;
    let timer;
    const read = async () => {
      try {
        const { data } = await api.request(`${path(sessionID)}/task/${encodeURIComponent(receipt.taskID)}`);
        if (!current) return;
        setTask(data);
        if (!isActive(data)) return;
      } catch {
        // A fork keeps the message but not the task. The link still opens the session.
        if (!current) return;
      }
      timer = setTimeout(read, POLL_MS);
    };
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [sessionID, receipt.taskID, live]);
  const time = elapsed(task, now);
  return html`<button
    class=${`delegate-link delegate-link--${task.status}`}
    data-task-id=${receipt.taskID}
    onClick=${() => controller.selectSession(receipt.childSessionID)}
  >
    <span class="delegate-link__glyph" aria-hidden="true">↗</span>
    <span class="delegate-link__title">${task.title || receipt.childSessionID}</span>
    <span class="delegate-link__meta">
      <span>${modelLabel(task)}</span>
      <span class="delegate-link__status">${statusLabel(task)}</span>
      ${time ? html`<span class="task-elapsed">${time}</span>` : null}
    </span>
    ${live && task.progress ? html`<span class="delegate-link__progress">${task.progress}</span>` : null}
  </button>`;
}

function TaskRow({ base, task, now, open, changed }) {
  const [action, setAction] = useState("");
  const [detail, setDetail] = useState(null);
  const result = useRef(null);
  const reader = useRef(null);
  const active = isActive(task);
  const kind = active ? "active" : task.status === "failed" ? "failed" : "done";
  const url = `${base}/task/${encodeURIComponent(task.taskID)}`;
  const preview = active ? task.progress : task.preview;
  const time = elapsed(task, now);
  useEffect(() => {
    if (detail) result.current?.focus();
  }, [detail]);
  async function act(name) {
    if (action) return;
    if (name === "cancel" && !confirm("Cancel this task and its descendants?")) return;
    setAction(name);
    try {
      if (name === "cancel") {
        await api.json(url + "/cancel", "POST", {});
        changed();
      } else setDetail((await api.request(url)).data);
    } catch (error) {
      report(error);
    } finally {
      setAction("");
    }
  }
  return html`<li class=${`delegate-row delegate-row--${kind}`}>
    <div class="delegate-row__copy">
      <strong title=${task.title}>${task.title}</strong>
      <div class="delegate-row__meta"><span>${task.role}</span><span>${modelLabel(task)}</span></div>
      ${preview ? html`<p class="delegate-row__preview">${preview}</p>` : null}
    </div>
    <div class="delegate-row__state">
      <span class=${`task-status--${kind}`} role="status">${statusLabel(task)}</span>
      <span class="task-elapsed" aria-hidden="true">${time}</span>
    </div>
    <div class="delegate-row__actions">
      <button class="quiet-button" aria-label=${`Open child: ${task.title}`} onClick=${() => open(task.childSessionID)}>
        Open child
      </button>
      ${active
        ? html`<button
            class="quiet-button danger-text"
            disabled=${Boolean(action)}
            aria-label=${`Cancel task: ${task.title}`}
            onClick=${() => act("cancel")}
          >
            ${action ? "Cancelling…" : "Cancel"}
          </button>`
        : html`<button ref=${reader} class="quiet-button" disabled=${Boolean(action)} onClick=${() => act("read")}>
            ${action ? "Reading result…" : "Read result"}
          </button>`}
    </div>
    ${task.permissionPending || task.questionPending
      ? html`<p class="task-question">Open the child to answer it. Permission decisions stay with you.</p>`
      : null}
    ${detail
      ? html`<section ref=${result} class="task-result" tabindex="-1" aria-label=${`Full result: ${task.title}`}>
          <div class="task-result__heading">
            <strong>Result · ${statusLabel(detail)}</strong>
            <button
              class="quiet-button"
              onClick=${() => {
                setDetail(null);
                reader.current?.focus();
              }}
            >
              Close result
            </button>
          </div>
          <pre>${detail.summary || "No result text was recorded."}</pre>
        </section>`
      : null}
  </li>`;
}

/** Filtered, paged tasks for one session. Mounted only while the dialog is open. */
export function DelegateList({ id, open, version }) {
  const base = path(id);
  const [filter, setFilter] = useState("active");
  const [cursors, setCursors] = useState([""]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const cursor = cursors.at(-1);
  const now = useClock(Boolean(data?.active || isActive(data?.parent)));
  useEffect(() => {
    let current = true;
    let timer;
    const read = async () => {
      try {
        const query = `status=${filter}${cursor ? `&cursor=${cursor}` : ""}`;
        const response = await api.request(`${base}/task?${query}`);
        if (!current) return;
        setData(response.data);
        setError("");
      } catch (failure) {
        if (!current) return;
        setError(failure?.message || String(failure));
      }
      setLoading(false);
      timer = setTimeout(read, POLL_MS);
    };
    setLoading(true);
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [base, filter, cursor, revision, version]);
  const refresh = () => setRevision((value) => value + 1);
  // Counts and the parent belong to the session, so they stay while a page loads.
  const clear = () => setData((value) => value && { ...value, tasks: [], nextCursor: null });
  const page = (next) => {
    clear();
    setCursors(next);
  };
  const choose = (value) => {
    if (value === filter) return;
    page([""]);
    setFilter(value);
  };
  const counts = { active: data?.active, finished: data?.finished, all: data?.total };
  const { parent, parentTitle, tasks = [], nextCursor } = data || {};
  return html`<div class="delegates-content" aria-busy=${loading}>
    ${parent
      ? html`<div class="parent-task-bar">
          <div class="parent-task-bar__copy">
            <strong title=${parent.title}>${parent.title}</strong>
            <span role="status">${statusLabel(parent)}</span>
            <span class="task-elapsed" aria-hidden="true">${elapsed(parent, now)}</span>
          </div>
          <button
            class="quiet-button"
            aria-label=${`Open parent: ${parentTitle || "Untitled session"}`}
            onClick=${() => open(parent.parentSessionID)}
          >
            Open parent
          </button>
        </div>`
      : null}
    <div class="delegates-toolbar">
      <div class="delegates-filters" role="group" aria-label="Filter tasks">
        ${["active", "finished", "all"].map(
          (value) =>
            html`<button
              class=${`delegates-filter ${filter === value ? "is-selected" : ""}`}
              aria-pressed=${filter === value}
              onClick=${() => choose(value)}
            >
              ${value[0].toUpperCase() + value.slice(1)}<span>${counts[value] ?? "–"}</span>
            </button>`,
        )}
      </div>
      <button class="quiet-button" disabled=${loading} onClick=${refresh}>Refresh</button>
    </div>
    <div class="delegates-scroll">
      ${error ? html`<p class="task-error" role="alert">${error}</p>` : null}
      ${tasks.length
        ? html`<ul class="delegate-list">
            ${tasks.map(
              (task) =>
                html`<${TaskRow} key=${task.taskID} base=${base} task=${task} now=${now} open=${open} changed=${refresh} />`,
            )}
          </ul>`
        : html`<p class="delegates-empty muted" role="status">
            ${loading ? "Loading delegates…" : filter === "all" ? "No delegated tasks." : `No ${filter} delegates.`}
          </p>`}
    </div>
    ${cursors.length > 1 || nextCursor
      ? html`<footer class="delegates-footer">
          <span>Page ${cursors.length}</span>
          <div>
            <button
              class="quiet-button"
              disabled=${loading || cursors.length === 1}
              onClick=${() => page(cursors.slice(0, -1))}
            >
              Previous
            </button>
            <button class="quiet-button" disabled=${loading || !nextCursor} onClick=${() => page([...cursors, nextCursor])}>
              Next
            </button>
          </div>
        </footer>`
      : null}
  </div>`;
}
