import { html, useEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { trapFocus } from "../lib/focus.js";
import { useModalFocus } from "../lib/modal-focus.js";
import { COLOR_THEMES } from "../lib/themes.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { discardGlobalSettings, editGlobalSettings, loadGlobalSettings, saveGlobalSettings, setPolicy, settingsDirty } from "../state/global-settings.js";

const SECTIONS = [
  { id: "agent", label: "Model & reasoning", title: "Agent defaults", detail: "Start new sessions with your preferred model and reasoning effort." },
  { id: "capabilities", label: "Capabilities", title: "Capabilities", detail: "Choose which groups of tools the agent can use by default." },
  { id: "tools", label: "Tool overrides", title: "Tool overrides", detail: "Allow or deny individual tools, regardless of their capability policy." },
  { id: "appearance", label: "Appearance", title: "Appearance", detail: "Your browser, your colors. Changes apply immediately." },
];

const CAPABILITY_LABELS = {
  "file.read": ["Read files", "Read text and other files in the workspace."],
  "file.write": ["Change files", "Create and edit files with the editing tools the model supports."],
  "file.search": ["Search files", "Find files and search their contents."],
  shell: ["Run commands", "Execute shell commands and Python, and manage background processes."],
  "image.attach": ["View images", "Let the assistant inspect local images without displaying them in chat."],
  "image.generate": ["Generate images", "Create images with models that support it."],
  "audio.listen": ["Listen to audio", "Let the assistant hear local audio with models that support it."],
  "video.view": ["Watch video", "Let the assistant watch local video with models that support it."],
  "web.fetch": ["Read web pages", "Fetch a URL and read its content."],
  "web.search": ["Search the web", "Find web pages and return links and snippets."],
  "web.research": ["Research the web", "Search and read sources to answer a question."],
  "session.cooperate": ["Delegate and coordinate", "Delegate tasks, start sessions, and message other sessions."],
  html: ["Interactive HTML", "Preview and show charts, diagrams, and small apps in chat."],
  mcp: ["MCP tools", "Inspect and call tools on configured MCP servers. Server definitions stay in mcp.json."],
};

const THEMES = [
  { value: "light", label: "Light", detail: "A bright workspace" },
  { value: "dark", label: "Dark", detail: "The original byoke look" },
  { value: "system", label: "System", detail: "Follow your device" },
];

export function Settings() {
  const open = useStore((state) => state.ui.settingsOpen);
  const settings = useStore((state) => state.globalSettings);
  const [section, setSection] = useState("agent");
  const dirty = settingsDirty(settings);
  const content = useRef(null);
  useEffect(() => { if (open) void loadGlobalSettings(); }, [open]);
  useEffect(() => { if (content.current) content.current.scrollTop = 0; }, [section, open]);
  useEffect(() => {
    if (!dirty && !settings.saving) return;
    const warn = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, settings.saving]);
  const dialog = useRef(null);
  useModalFocus(dialog, open);
  if (!open) return null;
  const close = () => controller.toggleSettings(false);
  const current = SECTIONS.find((item) => item.id === section);
  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); close(); return;
    }
    trapFocus(dialog.current, event);
  };
  return html`<div class="modal-backdrop settings-backdrop" onMouseDown=${(event) => event.target === event.currentTarget && close()}>
    <section class="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" aria-describedby="settings-description" tabindex="-1" ref=${dialog} onKeyDown=${onKeyDown}>
      <header class="settings-header">
        <div><h2 id="settings-title">Settings${dirty ? html`<span class="settings-unsaved" aria-hidden="true">Unsaved</span>` : null}</h2><p id="settings-description">Agent defaults and your workspace appearance.</p></div>
        <button class="icon-button" aria-label="Close settings" onClick=${close}>×</button>
      </header>
      <div class="settings-layout">
        <nav class="settings-nav" aria-label="Settings sections">
          <span class="settings-nav__scope">Global agent</span>
          ${SECTIONS.filter((item) => item.id !== "appearance").map((item) => html`<button key=${item.id} aria-current=${section === item.id ? "page" : null} onClick=${() => setSection(item.id)}>${item.label}</button>`)}
          <span class="settings-nav__scope settings-nav__scope--browser">This browser</span>
          <button aria-current=${section === "appearance" ? "page" : null} onClick=${() => setSection("appearance")}>Appearance</button>
          <p class="settings-nav__note">Shared with the CLI<br /><code>~/.byoke/config.json</code></p>
        </nav>
        <div class="settings-content" ref=${content}>
          <div class="settings-page-heading"><h3>${current.title}</h3><p class="settings-description">${current.detail}</p></div>
          ${section === "appearance" ? html`<${Appearance} />` : html`
            <div class="settings-scope-note">Global defaults. Workspace config can override these values. Existing sessions keep their current configuration.</div>
            ${settings.error ? html`<div class="settings-error" role="alert"><span>${settings.error}</span>${!dirty ? html`<button class="secondary-action" disabled=${settings.loading} onClick=${() => loadGlobalSettings()}>Retry</button>` : null}${settings.conflict ? html`<p>Your edits are kept. Use Discard & reload to load the file's latest values before editing again.</p>` : null}</div>` : null}
            ${settings.loading ? html`<p class="settings-loading" role="status">Loading global configuration…</p>` : settings.draft && settings.snapshot ? html`
              <fieldset class="settings-fields" disabled=${settings.saving || settings.conflict}>
                ${section === "agent" ? html`<${AgentDefaults} settings=${settings} />` : section === "capabilities" ? html`<${Capabilities} settings=${settings} />` : html`<${ToolOverrides} settings=${settings} />`}
              </fieldset>
              <details class="settings-file"><summary>Configuration file</summary><code>${settings.snapshot.path}</code><p>These are global overrides, not workspace or session settings.</p><pre>${JSON.stringify(settings.draft, null, 2)}</pre><button class="quiet-button" disabled=${settings.saving || settings.conflict} onClick=${() => editGlobalSettings({ default_model: null, default_reasoning_effort: null, capabilities: {}, tools: {} })}>Clear global overrides</button></details>
            ` : null}
          `}
        </div>
      </div>
      <footer class="settings-footer">
        <span role="status">${settings.saving ? "Saving global settings…" : dirty ? "Unsaved global changes. Kept if you close this menu." : settings.saved ? "Global settings saved." : section === "appearance" ? "Appearance is saved in this browser." : "Global settings are shared with the CLI."}</span>
        <div class="settings-footer__actions">
          ${section === "appearance" && !dirty ? html`<button class="quiet-button" onClick=${() => controller.resetPreferences()}>Reset defaults</button>` : html`<button class="quiet-button" disabled=${!dirty || settings.saving} onClick=${() => discardGlobalSettings()}>${settings.conflict ? "Discard & reload" : "Discard"}</button><button class="primary" disabled=${!dirty || settings.loading || settings.saving || settings.conflict} onClick=${() => saveGlobalSettings()}>Save changes</button>`}
        </div>
      </footer>
    </section>
  </div>`;
}

function AgentDefaults({ settings }) {
  const { draft, snapshot } = settings;
  const models = snapshot.models || [];
  const selected = models.find((model) => model.id === draft.default_model);
  const providers = [...new Set(models.map((model) => model.provider))];
  const efforts = selected?.reasoningEfforts || ["none", "low", "medium", "high", "xhigh", "max"];
  const [custom, setCustom] = useState(() => !!draft.default_model && !selected);
  const [customEffort, setCustomEffort] = useState(() => !!draft.default_reasoning_effort && !efforts.includes(draft.default_reasoning_effort));
  useEffect(() => {
    setCustom(!!draft.default_model && !selected);
    setCustomEffort(!!draft.default_reasoning_effort && !efforts.includes(draft.default_reasoning_effort));
  }, [snapshot]);
  const customModel = custom || (!!draft.default_model && !selected);
  const showCustomEffort = customEffort || (!!draft.default_reasoning_effort && !efforts.includes(draft.default_reasoning_effort));
  return html`<div class="agent-defaults">
    <label class="settings-field" for="settings-default-model"><span>Default model</span><small>Choose a catalog model or enter an exact provider:model reference.</small>
      <select id="settings-default-model" aria-label="Default model" value=${customModel ? "__custom" : draft.default_model || ""} onChange=${(event) => { const value = event.currentTarget.value; setCustom(value === "__custom"); if (value !== "__custom") editGlobalSettings({ default_model: value || null }); }}>
        <option value="">No global default</option>
        ${providers.map((provider) => html`<optgroup label=${provider} key=${provider}>${models.filter((model) => model.provider === provider).map((model) => html`<option value=${model.id} key=${model.id}>${model.name}</option>`)}</optgroup>`)}
        <option value="__custom">Custom model…</option>
      </select>
    </label>
    ${customModel ? html`<label class="settings-field">Custom model reference<input aria-label="Custom model reference" placeholder="provider:model" value=${draft.default_model || ""} onInput=${(event) => { setCustom(true); editGlobalSettings({ default_model: event.currentTarget.value || null }); }} autocomplete="off" spellcheck="false" /></label>` : null}
    <label class="settings-field" for="settings-default-effort"><span>Reasoning effort</span><small>Leave blank to use the model default. Supported values depend on the model.</small>
      <select id="settings-default-effort" aria-label="Reasoning effort" value=${showCustomEffort ? "__custom" : draft.default_reasoning_effort || ""} onChange=${(event) => { const value = event.currentTarget.value; setCustomEffort(value === "__custom"); if (value !== "__custom") editGlobalSettings({ default_reasoning_effort: value || null }); }}>
        <option value="">Model default</option>${efforts.map((effort) => html`<option value=${effort} key=${effort}>${effort}</option>`)}
        <option value="__custom">Custom effort…</option>
      </select>
    </label>
    ${showCustomEffort ? html`<label class="settings-field">Custom reasoning effort<input aria-label="Custom reasoning effort" placeholder="Provider-specific value" value=${draft.default_reasoning_effort || ""} onInput=${(event) => { setCustomEffort(true); editGlobalSettings({ default_reasoning_effort: event.currentTarget.value || null }); }} autocomplete="off" spellcheck="false" /></label>` : null}
    ${selected ? html`<div class="settings-model-note"><strong>${selected.name}</strong><code>${selected.provider}</code><p>Reasoning efforts: ${efforts.join(", ") || "Model default only"}.</p></div>` : draft.default_model ? html`<p class="settings-description">This model is not in the local catalog. The reference is kept as entered. Configure its provider before starting a session.</p>` : null}
    <p class="settings-description">Clear either field to remove its global override. Selecting a model here does not send a provider request.</p>
  </div>`;
}

function PolicySelect({ label, value, fallback, onChange }) {
  return html`<select aria-label=${label} value=${value || "default"} onChange=${(event) => onChange(event.currentTarget.value)}>
    <option value="default">${fallback}</option><option value="allow">Allow</option><option value="deny">Deny</option>
  </select>`;
}

function Capabilities({ settings }) {
  const known = settings.snapshot.capabilities || [];
  const unknown = Object.keys(settings.draft.capabilities).filter((id) => !known.some((item) => item.id === id));
  const rows = [...known, ...unknown.map((id) => ({ id, description: "Custom capability. It applies when a matching capability is installed." }))];
  return html`<div class="settings-policy-list">
    ${rows.map((item) => {
      const allowed = settings.snapshot.defaults.capabilities[item.id] === "allow";
      const [label, detail] = Object.hasOwn(CAPABILITY_LABELS, item.id) ? CAPABILITY_LABELS[item.id] : [item.id, item.description];
      return html`<div class="settings-policy-row" key=${item.id}><div><strong>${label}</strong><code class="settings-capability-id">${item.id}</code><p>${detail}</p></div><${PolicySelect} label=${`Policy for ${item.id}`} value=${settings.draft.capabilities[item.id]} fallback=${`Default · ${allowed ? "allow" : "deny"}`} onChange=${(value) => setPolicy("capabilities", item.id, value)} /></div>`;
    })}
    <${AddOverride} section="capabilities" existing=${settings.draft.capabilities} />
  </div>`;
}

function ToolOverrides({ settings }) {
  const entries = Object.entries(settings.draft.tools);
  return html`<div>
    <div class="settings-scope-note">Exact names only, such as <code>command_exec</code> or <code>web_search</code>. An explicit tool policy takes priority over its capability. Wildcards are not supported.</div>
    ${entries.length ? html`<div class="settings-policy-list">${entries.map(([name, policy]) => html`<div class="settings-policy-row" key=${name}><code>${name}</code><div class="settings-tool-actions"><${PolicySelect} label=${`Policy for tool ${name}`} value=${policy} fallback="Use capability" onChange=${(value) => setPolicy("tools", name, value)} /><button class="icon-button" aria-label=${`Remove override for ${name}`} onClick=${() => setPolicy("tools", name, "default")}>×</button></div></div>`)}</div>` : html`<div class="settings-empty"><strong>No tool overrides</strong><p>Tools follow their capability policy. Add an override only when a tool needs a different rule.</p></div>`}
    <${AddOverride} section="tools" existing=${settings.draft.tools} />
  </div>`;
}

function AddOverride({ section, existing }) {
  const [name, setName] = useState("");
  const [policy, setLocalPolicy] = useState("deny");
  const [error, setError] = useState(null);
  const label = section === "tools" ? "Tool name" : "Capability ID";
  const add = (event) => {
    event.preventDefault();
    const key = name.trim();
    if (!key || (section === "tools" && /[*?\[]/.test(key))) { setError("Enter an exact name without wildcards."); return; }
    if (Object.hasOwn(existing, key)) { setError("An override already exists for this name. Edit its policy above."); return; }
    setPolicy(section, key, policy); setName(""); setError(null);
  };
  return html`<form class="settings-add-override" onSubmit=${add} key=${section}>
    <h4>${section === "tools" ? "Add a tool override" : "Add a capability override"}</h4>
    <div class="settings-add-override__fields"><label>${label}<input aria-label=${label} value=${name} onInput=${(event) => { setName(event.currentTarget.value); setError(null); }} placeholder=${section === "tools" ? "e.g. command_exec" : "e.g. custom.capability"} spellcheck="false" /></label><label>Policy<select aria-label=${`New ${section} policy`} value=${policy} onChange=${(event) => setLocalPolicy(event.currentTarget.value)}><option value="deny">Deny</option><option value="allow">Allow</option></select></label><button class="secondary-action" type="submit" disabled=${!name.trim()}>Add override</button></div>
    ${error ? html`<p class="inline-error" role="alert">${error}</p>` : null}
  </form>`;
}

function Appearance() {
  const preferences = useStore((state) => state.preferences);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const change = () => setSystemDark(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const mode = preferences.theme === "system" ? (systemDark ? "dark" : "light") : preferences.theme;
  return html`<div class="settings-appearance">
        <fieldset class="theme-setting">
          <legend>Appearance</legend>
          <p class="settings-description" id="theme-description">Light, dark, or follow your device.</p>
          <div class="theme-options">
            ${THEMES.map((theme) => html`<label class=${`theme-option ${preferences.theme === theme.value ? "is-selected" : ""}`} key=${theme.value}>
              <input type="radio" name="theme" value=${theme.value} aria-label=${theme.label} checked=${preferences.theme === theme.value} aria-describedby="theme-description" onChange=${() => controller.updatePreferences({ theme: theme.value })} />
              <span class=${`theme-preview theme-preview--${theme.value}`} aria-hidden="true"><span class="theme-preview__sidebar"></span><span class="theme-preview__content"><i></i><i></i><i></i><span></span></span></span>
              <span class="theme-option__label">${theme.label}<span class="theme-option__check" aria-hidden="true">${preferences.theme === theme.value ? "✓" : ""}</span></span>
              <small>${theme.detail}</small>
            </label>`)}
          </div>
        </fieldset>
        <fieldset class="theme-setting color-theme-setting">
          <legend>Color theme</legend>
          <p class="settings-description" id="color-theme-description">Choose a palette.</p>
          <div class="color-theme-options">
            ${COLOR_THEMES.map((theme) => html`<label class=${`theme-option color-theme-option ${preferences.colorTheme === theme.value ? "is-selected" : ""}`} key=${theme.value}>
              <input type="radio" name="color-theme" value=${theme.value} aria-label=${theme.label} checked=${preferences.colorTheme === theme.value} aria-describedby="color-theme-description" onChange=${() => controller.updatePreferences({ colorTheme: theme.value })} />
              <span class="color-theme-preview" data-theme=${mode} data-color-theme=${theme.value} aria-hidden="true">
                <span class="color-theme-preview__sidebar"><i></i><i></i><i></i></span>
                <span class="color-theme-preview__content"><span><i></i><i></i><i></i></span><span class="color-theme-preview__prompt"></span><span class="color-theme-preview__swatches"><i></i><i></i><i></i><i></i></span></span>
              </span>
              <span class="theme-option__label">${theme.label}<span class="theme-option__check" aria-hidden="true">${preferences.colorTheme === theme.value ? "✓" : ""}</span></span>
              <small>${theme.variants[mode]}</small>
            </label>`)}
          </div>
        </fieldset>
  </div>`;
}
