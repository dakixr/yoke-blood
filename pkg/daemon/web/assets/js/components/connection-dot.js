import { html } from "../../vendor/htm-preact.js";
import { useStore } from "../state/hooks.js";
import { connectionStatusDescriptor } from "./sidebar-status.js";

export function ConnectionDot() {
  const connection = useStore((state) => state.connection);
  const status = connectionStatusDescriptor(connection);
  const label = `byoke connection: ${status.label}${!connection.current && connection.error ? `. ${connection.error}` : ""}`;
  return html`<span class=${`connection-dot ${connection.current ? "is-current" : "is-stale"}`} role="img" tabindex="0" aria-label=${label} title=${label}></span>`;
}
