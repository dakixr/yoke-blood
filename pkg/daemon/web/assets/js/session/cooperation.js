import { html, useEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";
import { controller } from "../state/controller.js";
import { DelegateList } from "./delegates.js";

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

function Inbox({ id, open, reply, version }) {
  const [mail, setMail] = useState(null);
  useEffect(() => {
    let current = true;
    let timer;
    const read = async () => {
      try {
        const { data } = await api.request(path(id) + "/mailbox");
        if (current) setMail(data.messages);
      } catch (error) {
        if (current) report(error);
      }
      if (current) timer = setTimeout(read, 3000);
    };
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, version]);
  return html`<div class="delegates-scroll">
    <p class="session-key">This session: <code>${id}</code></p>
    ${mail && !mail.length ? html`<p class="delegates-empty muted">No peer messages yet.</p>` : null}
    ${(mail || []).map(
      (m) =>
        html`<section class="peer-message" key=${m.id}>
          <div class="task-result__heading">
            <button class="quiet-button" onClick=${() => open(m.from)}>↗ ${m.from}</button>
            <button class="quiet-button" onClick=${() => reply(m.from)}>Reply</button>
          </div>
          <pre>${m.text}</pre>
        </section>`,
    )}
  </div>`;
}

function Panel({ id, close }) {
  const dialog = useRef(null);
  const retry = useRef(null);
  const [view, setView] = useState("Delegates");
  const [text, setText] = useState("");
  const [peer, setPeer] = useState("");
  const [sending, setSending] = useState(false);
  const [version, setVersion] = useState(0);
  const base = path(id);
  const delegating = view === "Delegates";
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  async function send(e) {
    e.preventDefault();
    if (sending || !text.trim()) return;
    const intent = JSON.stringify([view, peer, text]);
    if (retry.current?.intent !== intent) retry.current = { intent, requestID: crypto.randomUUID() };
    const { requestID } = retry.current;
    setSending(true);
    try {
      if (delegating) await api.json(base + "/task", "POST", { task: text, requestID });
      else await api.json(base + "/mailbox", "POST", { session_id: peer.trim(), text, requestID });
      retry.current = null;
      setText("");
      setVersion((v) => v + 1);
    } catch (error) {
      report(error);
    } finally {
      setSending(false);
    }
  }
  function open(target) {
    close();
    controller.selectSession(target);
  }
  function dismiss(e) {
    if (e.target !== dialog.current) return;
    const rect = dialog.current.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) close();
  }
  return html`<dialog
    ref=${dialog}
    class="delegates-dialog"
    aria-labelledby="delegates-title"
    onClose=${close}
    onClick=${dismiss}
  >
    <header class="delegates-header">
      <h2 id="delegates-title">${view}</h2>
      <nav>
        ${["Delegates", "Inbox"].map(
          (name) =>
            html`<button
              class="quiet-button"
              aria-pressed=${view === name}
              onClick=${() => {
                setView(name);
                setText("");
              }}
            >
              ${name}
            </button>`,
        )}
        <button class="quiet-button" aria-label="Close delegates" onClick=${close}>Close</button>
      </nav>
    </header>
    ${delegating
      ? html`<${DelegateList} id=${id} open=${open} version=${version} />`
      : html`<${Inbox} id=${id} open=${open} reply=${setPeer} version=${version} />`}
    <form class="delegates-form" onSubmit=${send}>
      ${delegating
        ? null
        : html`<input
            aria-label="Recipient session ID"
            placeholder="Recipient session ID"
            required
            value=${peer}
            onInput=${(e) => setPeer(e.target.value)}
          />`}
      <textarea
        aria-label=${delegating ? "New task" : "Message"}
        required
        rows="2"
        placeholder=${delegating ? "Describe a self-contained task…" : "Message…"}
        value=${text}
        onInput=${(e) => setText(e.target.value)}
      ></textarea>
      <button class="primary small send-work" disabled=${sending || !text.trim()}>
        ${delegating ? "Delegate task" : "Send message"}
      </button>
    </form>
  </dialog>`;
}

export function ActivityMenu({ id, count }) {
  const [open, setOpen] = useState(false);
  return html`<button class="header-action" aria-haspopup="dialog" aria-expanded=${open} onClick=${() => setOpen(true)}>
      Delegates${count ? html`<span class="task-count">${count}</span>` : null}
    </button>
    ${open && html`<${Panel} id=${id} close=${() => setOpen(false)} />`}`;
}
