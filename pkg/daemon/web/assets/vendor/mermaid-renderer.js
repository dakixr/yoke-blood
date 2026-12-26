/* global mermaid */
// Shared by the sandboxed web frame and the native app's isolated view.
let nextID = 0;
let currentTheme;
let queue = Promise.resolve();

window.addEventListener("message", ({ source, data, ports }) => {
  // The static document may also be opened without the sandbox.
  if (window.origin !== "null" || source !== window.parent || typeof data?.diagram !== "string" || !ports[0])
    return;
  void renderDiagram(data.diagram, data.appearance).then((result) => {
    ports[0].postMessage(result);
    ports[0].close();
  });
});

// Mermaid's configuration is global, so initialization and rendering share one queue.
function renderDiagram(diagram, appearance) {
  const next = queue.then(() => render(diagram, appearance === "light" ? "default" : "dark"));
  queue = next;
  return next;
}

/** Resolves to { svg, title, width, height }, or null when the source is invalid. */
async function render(diagram, theme) {
  const container = document.body.appendChild(document.createElement("div"));
  try {
    if (theme !== currentTheme) {
      mermaid.initialize({
        theme,
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        htmlLabels: false,
        secure: [
          "secure",
          "securityLevel",
          "startOnLoad",
          "maxTextSize",
          "maxEdges",
          "suppressErrorRendering",
          "htmlLabels",
        ],
      });
      currentTheme = theme;
    }
    const { svg } = await mermaid.render(`byoke-mermaid-${++nextID}`, diagram, container);
    const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
    if (root.localName !== "svg") return null;
    // An SVG image needs intrinsic dimensions even when Mermaid sizes it with CSS.
    const [, , width, height] = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number) || [];
    if (!(width > 0 && height > 0)) return null;
    root.setAttribute("width", width);
    root.setAttribute("height", height);
    return {
      svg: new XMLSerializer().serializeToString(root),
      title: root.querySelector("title")?.textContent || "",
      width,
      height,
    };
  } catch {
    return null;
  } finally {
    container.remove();
  }
}
