import { errorMessage } from "../lib/errors.js";
import { html, useEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";
import { trapFocus } from "../lib/focus.js";
import { useModalFocus } from "../lib/modal-focus.js";
import { Icon } from "../components/icons.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { store } from "../state/store.js";
import { activeDelegates, delegateTitle, firstTitle, taskElapsed, taskIsTerminal, taskModelLabel, taskPreview, taskStatusLabel } from "./delegation-logic.js";
import { toolPresentation } from "./tool-presentation.js";

const REFRESH_MS = 2000;

/** What a delegate does now, or what it answered, in a few words. */
function delegateStep(task) {
  if (taskIsTerminal(task) || !task.step?.name) return taskPreview(task);
  const { name, target } = toolPresentation(task.step.name, task.step.arguments, null, "running");
  return [name, target].filter(Boolean).join(" ");
}

export function DelegatesButton({ sessionID }) {
  const [open, setOpen] = useState(false);
  const entry = useStore((state) => state.delegation[sessionID]);
  const connected = useStore((state) => state.connection.current);
  const tasks = activeDelegates(entry);
  const count = tasks.length;
  const waiting = tasks.some((task) => task.hasPendingPermission);
  const live = connected && count > 0;
  useEffect(() => {
    if (!live) return undefined;
    // The daemon announces when a delegate starts or ends, not each step it takes.
    const timer = setInterval(() => {
      if (!document.hidden) void controller.delegation.refresh(sessionID, { compact: true });
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [live, sessionID]);
  const label = waiting ? "Delegates, one needs an answer" : count ? `Delegates, ${count} active` : "Delegates";
  return html`<button class=${`header-action ${waiting ? "is-waiting" : ""}`} aria-label=${label} title=${waiting ? label : "Delegates"} aria-haspopup="dialog" aria-expanded=${open} onClick=${() => setOpen(true)}><${Icon} name="robot" />${count ? html`<span class="delegates-count" aria-hidden="true">${count}</span>` : null}</button>
    ${open ? html`<${DelegatesModal} key=${sessionID} sessionID=${sessionID} onClose=${() => setOpen(false)} />` : null}`;
}

function DelegatesModal({ sessionID, onClose }) {
  const dialog = useRef(null);
  useModalFocus(dialog);
  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    trapFocus(dialog.current, event);
  };
  const navigate = (id) => {
    onClose();
    void controller.selectSession(id);
  };
  return html`<div class="modal-backdrop delegates-backdrop" onMouseDown=${(event) => event.target === event.currentTarget && onClose()}>
    <section ref=${dialog} class="delegates-dialog" role="dialog" aria-modal="true" aria-labelledby="delegates-title" tabindex="-1" onKeyDown=${onKeyDown}>
      <header class="delegates-header"><h2 id="delegates-title">Delegates</h2><button class="quiet-button" aria-label="Close delegates" onClick=${onClose}>Close</button></header>
      <${DelegatedTasks} key=${sessionID} sessionID=${sessionID} onNavigate=${navigate} />
    </section>
  </div>`;
}

function DelegatedTasks({ sessionID, onNavigate }) {
  const connected = useStore((state) => state.connection.current);
  const snapshotRevision = useStore((state) => state.delegation[sessionID]?.snapshotRevision ?? null);
  const [filter, setFilter] = useState("active");
  const [cursors, setCursors] = useState([null]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [revision, setRevision] = useState(0);
  const panel = useRef({ data: null, request: null, filter, epoch: controller.lifecycleEpoch, retired: false });
  panel.current.filter = filter;
  const cursor = cursors[cursors.length - 1];
  const now = useTaskClock(Boolean(data?.active || (data?.parent && !taskIsTerminal(data.parent))));
  useEffect(() => {
    let previousDelta = store.getState().delegation[sessionID]?.delta;
    let previousSnapshot = store.getState().delegation[sessionID]?.snapshotRevision ?? null;
    // Store notifications are synchronous; a rendered delta can skip other tasks in a batched burst.
    return store.subscribe(() => {
      const entry = store.getState().delegation[sessionID];
      const current = panel.current;
      const nextSnapshot = entry?.snapshotRevision ?? null;
      if (current.epoch !== controller.lifecycleEpoch) {
        current.epoch = controller.lifecycleEpoch;
        current.retired = true;
        if (current.request) { current.request.owned = false; current.request.abort.abort(); }
        setLoading(false);
      }
      if (nextSnapshot !== previousSnapshot) {
        previousSnapshot = nextSnapshot;
        if (nextSnapshot !== null) {
          current.retired = false;
          if (current.request) { current.request.owned = false; current.request.abort.abort(); }
        }
      }
      const delta = entry?.delta;
      if (!delta || delta === previousDelta) return;
      previousDelta = delta;
      if (delta.task.parentSessionID !== sessionID && delta.task.childSessionID !== sessionID) return;
      const request = current.request;
      const known = current.data?.tasks.some((task) => task.taskID === delta.task.taskID);
      if (request?.owned && (!current.data || known || delta.task.childSessionID === sessionID || taskMembershipChanged(delta) || delta.created)) {
        const prior = request.updates.get(delta.task.taskID);
        request.updates.set(delta.task.taskID, {
          ...delta,
          previousStatus: prior ? prior.previousStatus : delta.previousStatus,
          created: Boolean(prior?.created || delta.created),
        });
      }
      const invalidate = delta.task.parentSessionID === sessionID && (delta.created ||
        (taskMembershipChanged(delta) && (current.filter !== "all" || (current.data && !known))));
      if (current.data) {
        current.data = mergePanelDelta(current.data, delta, sessionID);
        setData(current.data);
      }
      if (invalidate) {
        if (request) { request.owned = false; request.abort.abort(); }
        setRevision((value) => value + 1);
      }
    });
  }, [sessionID]);
  useEffect(() => {
    if (!connected || panel.current.retired) { setLoading(false); return; }
    const epoch = controller.lifecycleEpoch;
    const request = { abort: new AbortController(), owned: true, updates: new Map() };
    const owns = () => request.owned && controller.ownsLifecycle(epoch);
    panel.current.request = request;
    setLoading(true);
    setError(null);
    api.panelTasks(sessionID, { status: filter, cursor }, { signal: request.abort.signal }).then((response) => {
      if (!owns()) return;
      if (!Array.isArray(response?.data?.tasks)) throw new Error("Invalid task list response.");
      let snapshot = response.data;
      for (const delta of request.updates.values()) {
        // Aggregate counts cannot identify an off-page transition already present in a snapshot.
        if (delta.task.parentSessionID === sessionID && (delta.created ||
          (taskMembershipChanged(delta) && !snapshot.tasks.some((task) => task.taskID === delta.task.taskID)))) {
          setRevision((value) => value + 1);
          return;
        }
        snapshot = mergePanelDelta(snapshot, delta, sessionID);
      }
      panel.current.data = snapshot;
      setData(snapshot);
    }).catch((failure) => {
      if (owns() && failure?.name !== "AbortError") setError(errorMessage(failure));
    }).finally(() => {
      request.updates.clear();
      if (panel.current.request === request) panel.current.request = null;
      if (owns()) setLoading(false);
    });
    return () => {
      request.owned = false;
      request.abort.abort();
      request.updates.clear();
      if (panel.current.request === request) panel.current.request = null;
    };
  }, [sessionID, connected, filter, cursor, revision, snapshotRevision]);
  const rearm = () => {
    // A failed relationship snapshot must not disable an explicit retry.
    panel.current.epoch = controller.lifecycleEpoch;
    panel.current.retired = false;
  };
  const refresh = () => { rearm(); setRevision(value => value + 1); };
  const clearPage = () => {
    rearm();
    panel.current.data = null;
    const request = panel.current.request;
    if (request) { request.owned = false; request.abort.abort(); }
    setLoading(true);
    // Counts and parent identity belong to the session, not the selected page.
    setData((current) => current ? { ...current, tasks: [], hasMore: false, nextCursor: null } : null);
  };
  const changeFilter = (value) => { if (value === filter) return; clearPage(); setFilter(value); setCursors([null]); };
  const page = (next) => { clearPage(); setCursors(next); };
  return html`<section class="delegates-content" aria-label="Delegated tasks" aria-busy=${loading}>
    ${data?.parent ? html`<${ParentTaskBar} task=${data.parent} now=${now} onNavigate=${onNavigate} />` : null}
    <div class="delegates-toolbar">
      <div class="delegates-filters" role="group" aria-label="Filter tasks">${["active", "finished", "all"].map((value) => html`<button class=${filter === value ? "delegates-filter is-selected" : "delegates-filter"} aria-pressed=${filter === value} disabled=${!connected} onClick=${() => changeFilter(value)}>${value === "active" ? "Active" : value === "finished" ? "Finished" : "All"}<span>${data ? value === "active" ? data.active : value === "finished" ? data.finished : data.total : "—"}</span></button>`)}</div>
      <button class="quiet-button" disabled=${!connected || loading} onClick=${refresh}>Refresh</button>
    </div>
    <div class="delegates-scroll">
      ${!connected ? html`<p class="muted" role="status">Disconnected. Reconnect to update tasks.</p>` : null}
      ${error ? html`<div class="task-error" role="alert">${error}</div>` : null}
      ${loading && !data?.tasks.length ? html`<p class="delegates-empty muted" role="status">Loading delegates...</p>` : null}
      ${!loading && !error && data && !data.tasks.length ? html`<p class="delegates-empty muted">${data.total ? `No ${filter === "all" ? "more" : filter} delegates on this page.` : "No delegated tasks."}</p>` : null}
      ${data?.tasks.length ? html`<ul class="delegate-list">${data.tasks.map((task) => html`<${TaskRow} key=${task.taskID} sessionID=${sessionID} task=${task} now=${now} connected=${connected} onNavigate=${onNavigate} onChanged=${refresh} />`)}</ul>` : null}
    </div>
    <footer class="delegates-footer"><span>Page ${cursors.length}</span><div><button class="quiet-button" disabled=${!connected || loading || cursors.length === 1} onClick=${() => page(cursors.slice(0, -1))}>Previous</button><button class="quiet-button" disabled=${!connected || loading || !data?.hasMore} onClick=${() => page([...cursors, data.nextCursor])}>Next</button></div></footer>
  </section>`;
}

function taskIsActive(status) {
  return ["queued", "running", "waiting"].includes(status);
}

function taskMembershipChanged(delta) {
  return Boolean(delta.previousStatus) && taskIsActive(delta.previousStatus) !== taskIsActive(delta.task.status);
}

function mergePanelDelta(data, delta, sessionID) {
  const task = delta.task;
  if (task.childSessionID === sessionID) {
    if (data.parent && data.parent.taskID !== task.taskID && String(data.parent.startedAt) >= String(task.startedAt)) return data;
    return { ...data, parent: { ...data.parent, ...task } };
  }
  if (task.parentSessionID !== sessionID) return data;
  const previousStatus = data.tasks.find((item) => item.taskID === task.taskID)?.status ?? delta.previousStatus;
  const shift = previousStatus ? Number(taskIsActive(task.status)) - Number(taskIsActive(previousStatus)) : 0;
  return {
    ...data,
    active: data.active + shift,
    finished: data.finished - shift,
    tasks: data.tasks.map((item) => item.taskID === task.taskID ? { ...item, ...task } : item),
  };
}

function ParentTaskBar({ task, now, onNavigate }) {
  const sessions = useStore((state) => state.sessions);
  const parentTitle = firstTitle(sessions[task.parentSessionID]?.title, task.parentSessionTitle) || "Untitled parent session";
  const title = delegateTitle(task, sessions[task.childSessionID]?.title);
  return html`<div class="parent-task-bar">
    <div class="parent-task-bar__copy">
      <strong title=${title}>${title}</strong>
      <span>${taskModelLabel(task)}</span>
      <span role="status">${taskStatusLabel(task)}</span>
      <span class="task-elapsed" aria-hidden="true">${taskElapsed(task, now)}</span>
    </div>
    <button class="quiet-button" aria-label=${`Open parent: ${parentTitle}`} onClick=${() => onNavigate(task.parentSessionID)}>Open parent</button>
  </div>`;
}

function TaskRow({ sessionID, task, now, connected, onNavigate, onChanged }) {
  const [action, setAction] = useState(null);
  const [error, setError] = useState(null);
  const [detail, setDetail] = useState(null);
  const ownership = useRef(0);
  const resultRef = useRef(null);
  const readButtonRef = useRef(null);
  const title = delegateTitle(task, useStore((state) => state.sessions[task.childSessionID]?.title));
  const terminal = taskIsTerminal(task);
  const preview = delegateStep(task);
  useEffect(() => {
    ownership.current += 1;
    setAction(null);
    return () => { ownership.current += 1; };
  }, [sessionID, task.taskID, connected]);
  useEffect(() => { if (detail) resultRef.current?.focus(); }, [detail]);

  const runAction = async (kind) => {
    if (action) return;
    const generation = ++ownership.current;
    const epoch = controller.lifecycleEpoch;
    const owns = () => ownership.current === generation && controller.ownsLifecycle(epoch) && store.getState().ui.selectedSessionID === sessionID;
    setAction(kind);
    setError(null);
    try {
      if (kind === "read") {
        // Only an explicit full-result read acknowledges delivery; rows and navigation do not.
        const response = await api.task(sessionID, task.taskID, { acknowledge: true });
        if (!owns()) return;
        if (response?.data?.taskID !== task.taskID) throw new Error("Invalid task result response.");
        setDetail(response.data);
      } else {
        await api.cancelTask(sessionID, task.taskID);
        if (!owns()) return;
        onChanged?.();
        await Promise.all([controller.delegation.refresh(sessionID), controller.delegation.refresh(task.childSessionID)]);
      }
    } catch (failure) {
      if (owns()) setError(errorMessage(failure));
    } finally {
      if (owns()) setAction(null);
    }
  };

  return html`<li class=${`delegate-row ${task.status === "failed" ? "delegate-row--failed" : terminal ? "delegate-row--done" : "delegate-row--active"}`}>
    <div class="delegate-row__copy"><strong title=${title}>${title}</strong><div class="delegate-row__meta"><span>${task.role}</span><span>${taskModelLabel(task)}</span></div>${preview ? html`<p class="delegate-row__preview">${preview}</p>` : null}</div>
    <div class="delegate-row__state"><span class=${`task-status ${task.status === "failed" ? "task-status--failed" : terminal ? "task-status--done" : "task-status--active"}`} role="status">${taskStatusLabel(task)}</span><span class="task-elapsed" aria-hidden="true">${taskElapsed(task, now)}</span></div>
    <div class="delegate-row__actions">
      <button class="quiet-button" aria-label=${`Open child: ${title}`} onClick=${() => onNavigate(task.childSessionID)}>Open child</button>
      ${terminal ? html`<button ref=${readButtonRef} class="quiet-button" disabled=${!connected || Boolean(action)} onClick=${() => runAction("read")}>${action === "read" ? "Reading result..." : "Read result"}</button>` : html`<button class="quiet-button danger-text" disabled=${!connected || Boolean(action)} aria-label=${`Cancel task: ${title}`} onClick=${() => runAction("cancel")}>${action === "cancel" ? "Cancelling..." : "Cancel"}</button>`}
    </div>
    ${error ? html`<div class="task-error" role="alert">${error}</div>` : null}
    ${detail ? html`<section ref=${resultRef} class="task-result" tabindex="-1" aria-label=${`Full task result: ${title}`}>
      <div class="task-result__heading"><strong>Exact result · ${taskStatusLabel(detail)}</strong><button class="quiet-button" onClick=${() => { setDetail(null); readButtonRef.current?.focus(); }}>Close result</button></div>
      <pre>${detail.summary === null ? "No result text was recorded." : detail.summary}</pre>
      <div class="muted tiny">${detail.deliveryState === "delivered" ? "The parent session has this result." : "The parent session has not read this yet."}</div>
    </section>` : null}
  </li>`;
}

function useTaskClock(live) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return now;
}
