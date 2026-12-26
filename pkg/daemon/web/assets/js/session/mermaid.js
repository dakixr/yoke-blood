import { createDiagramViewer } from "./mermaid-viewer.js";

const rendererURL = new URL("../../vendor/mermaid-renderer.html", import.meta.url);
let renderer;

function loadRenderer() {
  renderer ||= new Promise((resolve) => {
    // Diagram source is untrusted. Give Mermaid a separate origin for layout.
    const frame = document.createElement("iframe");
    frame.className = "mermaid-renderer";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.src = rendererURL;
    frame.onload = () => resolve(frame.contentWindow);
    document.body.append(frame);
  });
  return renderer;
}

function requestDiagram(diagram, appearance, signal) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let pending = true;
    let sent = false;
    const finish = (result) => {
      pending = false;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      channel.port1.close();
      if (!sent) channel.port2.close();
      resolve(result);
    };
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, 10_000);
    signal.addEventListener("abort", cancel, { once: true });
    channel.port1.onmessage = ({ data }) => finish(data);
    loadRenderer().then((frame) => {
      if (pending && frame) {
        frame.postMessage({ diagram, appearance }, "*", [channel.port2]);
        sent = true;
      }
    });
  });
}

function upgradeBlock(element, code, source, { signal, onRendered }) {
  const block = code.parentElement;
  let viewer;
  signal.addEventListener("abort", () => {
    if (!viewer) return;
    viewer.dispose();
    if (element.contains(viewer.card)) viewer.card.replaceWith(block);
  }, { once: true });

  return async (appearance, paintSignal) => {
    const result = await requestDiagram(source, appearance, paintSignal);
    if (!result?.svg || paintSignal.aborted) return;

    // SVG loaded as an image is inert. Never mount generated markup in chat.
    const image = document.createElement("img");
    image.alt = result.title || "Mermaid diagram";
    image.draggable = false;
    const url = URL.createObjectURL(new Blob([result.svg], { type: "image/svg+xml" }));
    try {
      image.src = url;
      await image.decode();
      if (paintSignal.aborted || !element.isConnected || !element.contains(viewer?.card || block)
        || !image.naturalWidth || !image.naturalHeight) return;
      if (viewer) {
        viewer.replaceImage(image);
      } else {
        viewer = createDiagramViewer(image);
        block.replaceWith(viewer.card);
      }
      onRendered?.();
    } catch {
      // Keep the source or last good image when the browser can't display an update.
    } finally {
      URL.revokeObjectURL(url);
    }
  };
}

export function renderMarkdownDiagrams(element, { signal, onRendered }) {
  if (!element?.isConnected || signal.aborted) return;
  const diagrams = Array.from(element.querySelectorAll("pre > code[class]"), (code) => {
    if (!/^language-mermaid$/i.test(code.className)) return null;
    const source = code.textContent.trim();
    return source && source.length <= 50_000 ? upgradeBlock(element, code, source, { signal, onRendered }) : null;
  }).filter(Boolean);
  if (!diagrams.length) return;

  const root = document.documentElement;
  let appearance;
  let paint;
  const refresh = () => {
    const next = root.dataset.theme === "light" ? "light" : "dark";
    if (next === appearance || signal.aborted) return;
    appearance = next;
    paint?.abort();
    paint = new AbortController();
    for (const diagram of diagrams) void diagram(appearance, paint.signal);
  };
  const observer = new MutationObserver(refresh);
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  signal.addEventListener("abort", () => { observer.disconnect(); paint?.abort(); }, { once: true });
  refresh();
}
