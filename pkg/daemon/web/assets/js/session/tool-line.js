import { html } from "../../vendor/htm-preact.js";
import { Icon } from "../components/icons.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { namesSessions, toolIcon, toolPresentation } from "./tool-presentation.js";

// One tool call in the conversation. The inspector has the rest.
export function ToolLine({ sessionID, callID, name, arguments: rawArguments, result, status, live = false }) {
  // Few tools name a session or a delegate. The others need nothing from the store.
  const named = namesSessions(name);
  const sessions = useStore((state) => named ? state.sessions : null);
  const entry = useStore((state) => named ? state.delegation[sessionID] : null);
  const tasks = [...(entry?.activeTasks || []), ...(entry?.tasks || []), entry?.parent];
  const presentation = toolPresentation(name, rawArguments, result, status, { sessions, tasks });
  const label = [presentation.name, presentation.target, toolStatusLabel(status), presentation.error, "Open tool details"].filter(Boolean).join(" · ");
  return html`<button type="button" data-tool-call-id=${callID} class=${`tool-line tool-line--${status} ${live ? "tool-line--live" : ""}`} aria-label=${label} title=${label} onClick=${() => sessionID && callID && controller.openInspector("tool", { callID })}>
    <span class="tool-line__glyph" aria-hidden="true">${{ failed: "×", cancelled: "·" }[status] || html`<${Icon} name=${toolIcon(name)} />`}</span>
    <span class="tool-line__name">${presentation.name}</span>
    <code class="tool-line__target">${presentation.target}</code>
    ${presentation.error ? html`<span class="tool-line__summary">${presentation.error}</span>` : null}
    <span class="tool-line__details" aria-hidden="true">›</span>
  </button>`;
}

function toolStatusLabel(status) {
  if (status === "pending") return "queued";
  if (status === "running") return "working";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  return "done";
}
