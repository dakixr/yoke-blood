import { html, useEffect, useState } from "../vendor/htm-preact.js";
import { AuthScreen } from "./components/auth.js";
import { CommandPalette } from "./components/command-palette.js";
import { Settings } from "./components/settings.js";
import { Sidebar } from "./components/sidebar.js";
import { useSidebarEdgeReveal } from "./components/sidebar-edge-reveal.js";
import { installKeybindings } from "./lib/keyboard.js";
import { MainView } from "./session/session-view.js";
import { controller } from "./state/controller.js";
import { useStore } from "./state/hooks.js";

let inspectorModule;

function DeferredInspector() {
  const open = useStore((state) => Boolean(state.ui.inspector));
  const [component, setComponent] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || component) return;
    let current = true;
    setFailed(false);
    inspectorModule ||= import("./inspector/inspector.js");
    inspectorModule.then((module) => {
      if (current) setComponent(() => module.Inspector);
    }).catch(() => {
      if (current) setFailed(true);
    });
    return () => { current = false; };
  }, [open, component]);
  if (component) return html`<${component} />`;
  if (!open) return null;
  return html`<div class="notice-toast" role="status">
    <span>${failed ? "Inspector could not load. Refresh the page to retry." : "Loading inspector…"}</span>
    <button onClick=${() => controller.closeInspector()}>Close</button>
  </div>`;
}

export function App() {
  const authRequired = useStore((state) => state.auth.required);
  const capabilities = useStore((state) => state.capabilities);
  const connection = useStore((state) => state.connection);
  const sidebarOpen = useStore((state) => state.ui.sidebarOpen);
  const notice = useStore((state) => state.ui.notice);
  const noticePending = useStore((state) => state.ui.noticePending);
  const sidebarEdge = useSidebarEdgeReveal(sidebarOpen);

  useEffect(() => {
    const saved = Number(localStorage.getItem("yoke.web.sidebarWidth"));
    if (Number.isFinite(saved) && saved >= 230 && saved <= 420) {
      document.documentElement.style.setProperty("--sidebar-width", `${saved}px`);
    }
    return installKeybindings({
      palette: () => controller.togglePalette(true),
      newSession: () => {
        controller.togglePalette(false);
        controller.toggleSettings(false);
        controller.closeInspector();
        controller.drafts.create();
      },
      toggleSidebar: () => controller.toggleSidebar(),
      escape: () => controller.escape(),
      interrupt: () => controller.interruptSelectedSession(),
      rewind: () => controller.openRewind(),
      switchSession: (delta) => controller.switchSession(delta),
    });
  }, []);

  if (authRequired) return html`<${AuthScreen} />`;
  if (!capabilities) return html`<div class="app-shell">
    <aside class="sidebar is-open"></aside>
    <div class="boot-screen" role="status"><div>Connecting to byoke…</div>${connection.error ? html`<div class="inline-error">${connection.error}</div>` : null}</div>
  </div>`;

  return html`<div class="app-shell">
    
    ${!sidebarOpen ? html`<div
      class="sidebar-edge-reveal"
      aria-hidden="true"
      onPointerEnter=${sidebarEdge.beginEdgeReveal}
      onPointerLeave=${sidebarEdge.cancelEdgeReveal}
    ></div>` : null}
    <${Sidebar}
     
      peeking=${sidebarEdge.peeking}
      onPointerEnter=${sidebarEdge.holdSidebar}
      onPointerLeave=${sidebarEdge.releaseSidebar}
      onTransientClose=${sidebarEdge.dismissSidebar}
    />
    ${sidebarOpen ? html`<button class="sidebar-backdrop" aria-label="Close sessions" onClick=${() => controller.toggleSidebar()}></button>` : null}
    <div class="workspace">
      <${MainView} showConnectionBrand=${!sidebarOpen && !sidebarEdge.peeking} />
      <${DeferredInspector} />
    </div>
    <${CommandPalette} />
    <${Settings} />
    ${notice ? html`<div class="notice-toast" role="status">
      ${noticePending ? html`<span class="pending-spinner" aria-hidden="true"></span>` : null}
      <span>${notice}</span>
    </div>` : null}
  </div>`;
}
