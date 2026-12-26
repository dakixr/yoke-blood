import { html, useEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";
import { controller } from "../state/controller.js";

const path = (id) => "/api/v1/session/" + encodeURIComponent(id);
const report = (error) => controller.notice(error.message || String(error));

function ReviewHold({ session }) {
  const { id, recovery } = session;
  const [saving, setSaving] = useState(false);
  async function recover() {
    if (saving) return;
    setSaving(true);
    try {
      await api.json(path(id) + "/recovery", "POST", { id: recovery.id });
    } catch (error) {
      report(error);
    } finally {
      try {
        await Promise.all([controller.refreshQueue(id), controller.refreshSessionSummary(id)]);
      } catch (error) {
        report(error);
      }
      setSaving(false);
    }
  }
  return html`<section class="review-hold" aria-label="Queue recovery">
    <strong>Queue held for review</strong>
    <span>${recovery.message}</span>
    ${recovery.interruptedInputIDs.length
      ? html`<small>Interrupted inputs · ${recovery.interruptedInputIDs.join(", ")}</small>`
      : null}
    <button type="button" disabled=${saving || session.workspace?.status !== "available"} onClick=${recover}>
      Acknowledge and resume queue
    </button>
  </section>`;
}

export function ColdChoice({ session, busy }) {
  const [cold, setCold] = useState(session.coldCompaction);
  const [now, setNow] = useState(Date.now);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setCold(session.coldCompaction);
  }, [session.coldCompaction?.eligibleAfter, session.coldCompaction?.enabled]);
  const after = Date.parse(cold?.eligibleAfter);
  useEffect(() => {
    if (!Number.isFinite(after)) return;
    setNow(Date.now());
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, after - Date.now() + 25));
    return () => clearTimeout(timer);
  }, [after]);
  if (session.recovery) return html`<${ReviewHold} session=${session} />`;
  if (busy || !Number.isFinite(after) || now < after) return null;
  const toggle = async (e) => {
    const enabled = e.target.checked;
    setCold({ ...cold, enabled });
    setSaving(true);
    try {
      const { data } = await api.json(path(session.id) + "/cold", "PATCH", { enabled });
      setCold(data.coldCompaction);
    } catch (error) {
      setCold(cold);
      report(error);
    } finally {
      setSaving(false);
    }
  };
  return html`<label class="cold-choice"
    ><input type="checkbox" checked=${cold.enabled} disabled=${saving} onChange=${toggle} /> Compact after 30
    minutes idle <span>Applies to this session</span></label
  >`;
}

function Panel({ id, close }) {
  const dialog = useRef(null);
  const [view, setView] = useState("Delegates");
  const [tasks, setTasks] = useState([]);
  const [mail, setMail] = useState([]);
  const [parent, setParent] = useState(null);
  const [finished, setFinished] = useState(false);
  const retry = useRef(null);
  const [detail, setDetail] = useState(null);
  const [text, setText] = useState("");
  const [peer, setPeer] = useState("");
  const [sending, setSending] = useState(false);
  const [version, refresh] = useState(0);
  const base = path(id);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  useEffect(() => {
    let current = true,
      timer;
    async function read() {
      try {
        const { data } = await api.request(base + (view === "Delegates" ? "/task" : "/mailbox"));
        if (!current) return;
        if (view === "Delegates") {
          setTasks(data.tasks.filter((t) => t.parentSessionID === id));
          setParent(data.parentSessionID);
        } else setMail(data.messages);
        timer = setTimeout(read, 3000);
      } catch (e) {
        if (current) report(e);
      }
    }
    read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [base, view, version]);
  async function send(e) {
    e.preventDefault();
    if (sending || !text.trim()) return;
    const intent = JSON.stringify([view, peer, text]);
    if (retry.current?.intent !== intent) retry.current = { intent, requestID: crypto.randomUUID() };
    const { requestID } = retry.current;
    setSending(true);
    try {
      if (view === "Delegates") await api.json(base + "/task", "POST", { task: text, requestID });
      else await api.json(base + "/mailbox", "POST", { session_id: peer.trim(), text, requestID });
      retry.current = null;
      setText("");
      refresh((v) => v + 1);
    } catch (e) {
      report(e);
    } finally {
      setSending(false);
    }
  }
  async function taskAction(t, cancel) {
    const url = base + "/task/" + encodeURIComponent(t.taskID);
    try {
      if (cancel) {
        if (!confirm("Cancel this task and its descendants?")) return;
        await api.json(url + "/cancel", "POST", {});
        refresh((v) => v + 1);
      } else setDetail((await api.request(url)).data);
    } catch (e) {
      report(e);
    }
  }
  function open(id) {
    close();
    controller.selectSession(id);
  }
  function dismiss(e) {
    if (e.target !== dialog.current) return;
    const rect = dialog.current.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      close();
  }
  const active = tasks.filter((t) => ["running", "waiting_for_children"].includes(t.status));
  return html`<dialog
    ref=${dialog}
    class="collab"
    aria-label="Session coordination"
    onClose=${close}
    onClick=${dismiss}
  >
    <header><strong>Session activity</strong><button onClick=${close} aria-label="Close">✕</button></header>
    <nav>
      ${["Delegates", "Inbox"].map(
        (name) =>
          html`<button
            aria-pressed=${view === name}
            onClick=${() => {
              setView(name);
              setText("");
              setDetail(null);
            }}
          >
            ${name}
          </button>`,
      )}
    </nav>
    <small class="session-key">${id}</small>
    ${view === "Delegates"
      ? html`
          ${parent && html`<button onClick=${() => open(parent)}>↑ Parent session</button>`}
          ${tasks.length > active.length &&
          html`<label
            ><input type="checkbox" checked=${finished} onChange=${(e) => setFinished(e.target.checked)} />
            Show finished</label
          >`}
          ${!active.length && !finished && html`<p>No active delegates.</p>`}
          ${(finished ? tasks : active).map(
            (t) =>
              html`<section key=${t.taskID}>
                <button onClick=${() => open(t.childSessionID)}>↗ ${t.title}</button
                ><small
                  >${t.status.replaceAll("_", " ")} ·
                  ${t.selection.model}${t.permissionPending
                    ? " · Needs permission"
                    : t.questionPending
                      ? " · Needs an answer"
                      : ""}</small
                >
                ${["running", "waiting_for_children"].includes(t.status)
                  ? html`<button onClick=${() => taskAction(t, true)}>Cancel</button>`
                  : html`<button onClick=${() => taskAction(t, false)}>Result</button>`}
                ${detail?.taskID === t.taskID && html`<pre>${detail.summary || detail.status}</pre>`}
              </section>`,
          )}
        `
      : html`
          ${!mail.length && html`<p>No peer messages yet.</p>`}
          ${mail.map(
            (m) =>
              html`<section key=${m.id}>
                <button onClick=${() => open(m.from)}>↗ ${m.from}</button
                ><button onClick=${() => setPeer(m.from)}>Reply</button>
                <pre>${m.text}</pre>
              </section>`,
          )}
        `}
    <form onSubmit=${send}>
      ${view === "Inbox" &&
      html`<input
        placeholder="Recipient session ID"
        required
        value=${peer}
        onInput=${(e) => setPeer(e.target.value)}
      />`}
      <textarea
        required
        rows="3"
        placeholder=${view === "Delegates" ? "Describe a self-contained task…" : "Message…"}
        value=${text}
        onInput=${(e) => setText(e.target.value)}
      ></textarea>
      <button class="send-work" disabled=${sending || !text.trim()}>
        ${view === "Delegates" ? "Delegate task" : "Send message"}
      </button>
    </form>
  </dialog>`;
}

export function ActivityMenu({ id, count }) {
  const [open, setOpen] = useState(false);
  return html`<button class="header-action" onClick=${() => setOpen(true)}>
      Delegates${count ? html`<span class="task-count">${count}</span>` : null}
    </button>
    ${open && html`<${Panel} id=${id} close=${() => setOpen(false)} />`}`;
}
