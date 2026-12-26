import { html, useEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { controller } from "../state/controller.js";
import { DelegateLink } from "./delegates.js";
import { documentSource } from "./document.js";

function Artifact({ documentText, meta }) {
  const box = useRef(null);
  const frame = useRef(null);
  const [height, setHeight] = useState(Math.min(2000, Math.max(120, Number(meta.height) || 300)));
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  const source = useMemo(() => documentSource(documentText, theme), [documentText, theme]);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(document.documentElement.dataset.theme));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const receive = (e) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== "null" || e.data?.type !== "yoke-height")
        return;
      if (Number.isSafeInteger(e.data.height)) setHeight(Math.max(120, Math.min(2000, e.data.height)));
    };
    window.addEventListener("message", receive);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", receive);
    };
  }, []);
  const expand = () =>
    document.fullscreenElement ? document.exitFullscreen() : box.current.requestFullscreen();
  return html`<section class="artifact" ref=${box}>
    <header>
      <strong>${meta.title}</strong
      ><button onClick=${expand} aria-label="Toggle full screen">⛶ Full screen</button>
    </header>
    <iframe
      ref=${frame}
      title=${meta.title}
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      srcdoc=${source}
      height=${height}
    ></iframe>
  </section>`;
}

export function toolCard(call, raw, sessionID) {
  if (!raw || !["html_render", "delegate_task", "session_create"].includes(call.name)) return null;
  let result;
  try {
    result = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  if (call.name === "html_render") {
    if (!result?.ok || !result.htmlRender || typeof result.document !== "string") return null;
    return html`<${Artifact} key=${call.id} documentText=${result.document} meta=${result.htmlRender} />`;
  }
  const id = result?.childSessionID || result?.sessionID;
  if (!id) return null;
  if (result.taskID && result.childSessionID)
    return html`<${DelegateLink} key=${call.id} sessionID=${sessionID} receipt=${result} />`;
  return html`<button class="child-link" onClick=${() => controller.selectSession(id)}>
    <small>Session · ${result.selection?.model}</small>
    <strong>${result.title || id} ↗</strong>
  </button>`;
}
