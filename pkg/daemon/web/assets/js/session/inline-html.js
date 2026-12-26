import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";
import { artifactDocument } from "./artifact-document.js";
import { FRAME_SANDBOX } from "./document.js";

const inlineHeight = (height) => Math.min(2000, Math.max(120, height));
const recentArtifacts = new Map();

function remember(key, value) {
  const entry = { ...recentArtifacts.get(key), ...value };
  recentArtifacts.delete(key);
  recentArtifacts.set(key, entry);
  if (recentArtifacts.size > 16) recentArtifacts.delete(recentArtifacts.keys().next().value);
}

const themeColors = {
  background: "bg", foreground: "text", muted: "muted", card: "panel", border: "border",
  accent: "accent", "accent-foreground": "accent-foreground", "chart-2": "done",
  "chart-3": "attention", "chart-4": "danger", "chart-5": "working",
};

function appearance() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function readTheme() {
  const style = getComputedStyle(document.documentElement);
  const read = (name) => style.getPropertyValue(`--${name}`).trim();
  const colors = Object.fromEntries(Object.entries(themeColors).map(([token, name]) => [token, read(name)]));
  return { type: "byoke:artifact-theme", appearance: appearance(), colors, radius: read("radius") };
}

function useThemeFrame(documentText) {
  const frame = useRef(null);
  const [initial, setInitial] = useState(readTheme);
  const [readyID, setReadyID] = useState(null);
  const [failedID, setFailedID] = useState(null);
  const sent = useRef(initial);
  const reloadAllowed = useRef(false);
  const loadedID = useRef(null);
  const paintID = useMemo(() => crypto.getRandomValues(new Uint32Array(4)).join("-"), [documentText, initial]);
  useLayoutEffect(() => {
    const ready = (event) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== "null"
        || event.data?.type !== "byoke:artifact-ready" || event.data.paintID !== paintID) return;
      setReadyID(paintID);
      clearTimeout(timeout);
    };
    window.addEventListener("message", ready);
    const timeout = setTimeout(() => setFailedID(paintID), 30_000);
    return () => {
      window.removeEventListener("message", ready);
      clearTimeout(timeout);
    };
  }, [paintID]);
  useLayoutEffect(() => {
    const observer = new MutationObserver(() => {
      const next = readTheme();
      if (JSON.stringify(next) !== JSON.stringify(sent.current)) reloadAllowed.current = true;
      sent.current = next;
      if (loadedID.current === paintID) frame.current?.contentWindow?.postMessage({ ...next, paintID, reveal: true }, "*");
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-color-theme"] });
    const reload = (event) => {
      if (!reloadAllowed.current || event.source !== frame.current?.contentWindow || event.origin !== "null"
        || event.data?.type !== "byoke:artifact-theme-reload") return;
      reloadAllowed.current = false;
      setInitial(sent.current);
    };
    window.addEventListener("message", reload);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", reload);
    };
  }, [paintID]);
  const onLoad = () => {
    loadedID.current = paintID;
    frame.current?.contentWindow?.postMessage({ ...sent.current, paintID, reveal: true }, "*");
  };
  const source = useMemo(() => artifactDocument(documentText, { ...initial, paintID }), [documentText, initial, paintID]);
  return { frame, source, onLoad, ready: readyID === paintID, failed: failedID === paintID, restart: () => setInitial(readTheme()) };
}

export function HtmlToolArtifact({ sessionID, callID, toolName, status, result }) {
  if (!sessionID || !callID || toolName !== "html_render" || !["completed", "ok"].includes(status)) return null;
  return html`<${Artifact} key=${`${sessionID}:${callID}`} sessionID=${sessionID} callID=${callID} result=${result} />`;
}

function decodeResult(result) {
  if (typeof result !== "string") return result;
  try { return JSON.parse(result); } catch { return null; }
}

function PaintStatus({ restart }) {
  return html`<div class="inline-html__status inline-html__paint-error" role="status">The HTML artifact is taking too long to load. <button type="button" onClick=${restart}>Retry</button></div>`;
}

function InlineFrame({ title, documentText, fallbackHeight, cacheKey }) {
  const { frame, source, onLoad, ready, failed, restart } = useThemeFrame(documentText);
  const [measured, setMeasured] = useState(() => recentArtifacts.get(cacheKey)?.height ?? null);
  useEffect(() => {
    let pending = 0;
    let nextHeight;
    const receiveHeight = (event) => {
      const { type, height } = event.data || {};
      // The opaque sandbox reports dimensions, never instructions for the host.
      if (event.source !== frame.current?.contentWindow || event.origin !== "null"
        || type !== "yoke-height" || !Number.isSafeInteger(height) || height < 0) return;
      nextHeight = inlineHeight(height);
      if (!pending) pending = requestAnimationFrame(() => {
        pending = 0;
        remember(cacheKey, { height: nextHeight });
        setMeasured(nextHeight);
      });
    };
    window.addEventListener("message", receiveHeight);
    return () => {
      window.removeEventListener("message", receiveHeight);
      if (pending) cancelAnimationFrame(pending);
    };
  }, [cacheKey]);
  const height = measured ?? inlineHeight(fallbackHeight);
  return html`<iframe ref=${frame} title=${title} sandbox=${FRAME_SANDBOX} allow="fullscreen; autoplay; clipboard-write" referrerpolicy="no-referrer" srcdoc=${source} onLoad=${onLoad} data-ready=${ready ? "true" : "false"} style=${{ height: `${height}px` }}></iframe>
    ${!ready && failed ? html`<${PaintStatus} restart=${restart} />` : null}`;
}

function ExpandedArtifact({ title, documentText, onClose }) {
  const dialog = useRef(null);
  const { frame, source, onLoad, ready, failed, restart } = useThemeFrame(documentText);
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => { if (node.open) node.close(); };
  }, []);
  return html`<dialog ref=${dialog} class="inline-html-dialog" aria-label=${title} onClose=${onClose}>
    <header class="inline-html__bar">
      <span class="inline-html__title">${title}</span>
      <button type="button" autofocus onClick=${() => dialog.current.close()}>Close full screen</button>
    </header>
    <iframe ref=${frame} title=${title} sandbox=${FRAME_SANDBOX} allow="fullscreen; autoplay; clipboard-write" referrerpolicy="no-referrer" srcdoc=${source} onLoad=${onLoad} data-ready=${ready ? "true" : "false"}></iframe>
    ${!ready && failed ? html`<${PaintStatus} restart=${restart} />` : null}
  </dialog>`;
}

function Artifact({ sessionID, callID, result }) {
  const cacheKey = JSON.stringify([sessionID, callID]);
  const known = useMemo(() => decodeResult(result), [result]);
  const [detail, setDetail] = useState(() => recentArtifacts.get(cacheKey)?.detail ?? null);
  const [documentError, setDocumentError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const artifact = typeof known?.document === "string" ? known : detail;
  const reference = artifact?.htmlRender || known?.htmlRender;
  const documentText = artifact?.document;

  // Live results are shortened. The saved call holds the whole document.
  useEffect(() => {
    if (documentText) return;
    const abort = new AbortController();
    setDocumentError(false);
    api.toolCall(sessionID, callID, { signal: abort.signal }).then(({ data }) => {
      if (abort.signal.aborted) return;
      const saved = decodeResult(data?.result);
      if (typeof saved?.document !== "string") throw new Error("The artifact has no document.");
      remember(cacheKey, { detail: saved });
      setDetail(saved);
    }).catch(() => { if (!abort.signal.aborted) setDocumentError(true); });
    return () => abort.abort();
  }, [sessionID, callID, attempt, cacheKey, documentText]);

  const retry = () => { setDocumentError(false); setAttempt((value) => value + 1); };
  const failure = html`<div class="inline-html__status" role="status">Could not load the HTML artifact. <button type="button" onClick=${retry}>Retry</button></div>`;
  const title = typeof reference?.title === "string" ? reference.title : "HTML artifact";
  const fallbackHeight = Number(reference?.height) || 240;
  return html`<section class="inline-html" aria-label=${title}>
    ${documentError ? failure : documentText ? html`<${InlineFrame} title=${title} documentText=${documentText} fallbackHeight=${fallbackHeight} cacheKey=${cacheKey} />` : html`<div aria-busy="true" aria-label="Loading HTML artifact" style=${{ height: `${inlineHeight(fallbackHeight)}px` }}></div>`}
    ${documentText ? html`<button type="button" class="inline-html__expand" aria-label="Open full screen" title="Open full screen" onClick=${() => setExpanded(true)}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/></svg>
    </button>` : null}
    ${expanded && documentText ? html`<${ExpandedArtifact} title=${title} documentText=${documentText} onClose=${() => setExpanded(false)} />` : null}
  </section>`;
}
