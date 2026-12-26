import { documentSource } from "./document.js";

const MARKER = "/* byoke:initial-theme */ null";

// Runs inside the opaque frame. It accepts colors from the chat and nothing else.
const FOLLOW_THEME = `<style>body{background:transparent}html{scrollbar-width:none}html::-webkit-scrollbar{display:none}</style><script>(() => {
const initial = ${MARKER};
let applied;
function apply({ appearance, colors, radius }) {
  if (appearance !== "light" && appearance !== "dark") return false;
  const signature = JSON.stringify([appearance, colors, radius]);
  if (applied === signature) return false;
  applied = signature;
  const style = document.documentElement.style;
  style.colorScheme = appearance;
  for (const [name, value] of Object.entries(colors || {})) {
    if (/^[a-z0-9-]{1,30}$/.test(name) && typeof value === "string" && value.length <= 80 && CSS.supports("color", value)) style.setProperty("--" + name, value);
  }
  if (typeof radius === "string" && /^\\d{1,2}px$/.test(radius)) style.setProperty("--radius", radius);
  return true;
}
if (initial) apply(initial);
addEventListener("message", (event) => {
  if (event.source !== parent || event.data?.type !== "byoke:artifact-theme") return;
  if (!initial?.paintID || event.data.paintID !== initial.paintID) return;
  if (apply(event.data)) {
    // Canvases copy colors once. Authors can repaint in place instead of reloading.
    const unhandled = dispatchEvent(new CustomEvent("byoke:themechange", { detail: { appearance: event.data.appearance }, cancelable: true }));
    if (unhandled && document.querySelector("canvas, [_echarts_instance_]")) {
      parent.postMessage({ type: "byoke:artifact-theme-reload" }, "*");
      return;
    }
  }
  if (event.data.reveal && document.readyState === "complete") parent.postMessage({ type: "byoke:artifact-ready", paintID: initial.paintID }, "*");
});
})();</script>`;

/** The page a chat frame shows for one `html_render` result. */
export function artifactDocument(markup, theme) {
  const initial = JSON.stringify(theme).replace(/</g, "\\u003c");
  return documentSource(FOLLOW_THEME.replace(MARKER, () => initial) + markup, theme.appearance);
}
