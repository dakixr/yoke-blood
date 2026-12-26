// @ts-check

import { rememberCommand } from "./recent-commands.js";
import { store } from "./store.js";

/**
 * What a command does, for the prompt and the palette. `run` gets the session, or the draft for the
 * few commands with `draft`, and the text after the name. `args` commands take such text. `usage`
 * is shown when text is given to one that takes none, or is missing where it is needed.
 * A result of `false` keeps the prompt.
 */
const COMMANDS = {
  shortcuts: { draft: true, run: ({ app }) => { app.showShortcutHelp(); } },
  image: { draft: true, args: true, run: ({ app, args, palette }) => {
    if (palette) return app.notice("Paste or drop an image into the composer, or use its image button.");
    if (!args) return { action: "image" };
    app.notice("Browser image attachments use the file picker, drag and drop, or paste. Use /image without a path.");
    return false;
  } },
  new: { draft: true, run: ({ app, draftID, directory }) => {
    if (draftID) app.drafts.delete(draftID);
    app.drafts.create({ location: directory || null });
  } },
  model: { draft: true, run: ({ app }) => { requestAnimationFrame(() => app.focusModelSelector()); } },
  skill: { draft: true, args: true, run: runSkill },
  compact: { run: ({ app, sessionID }) => app.compact(sessionID) },
  pin: { run: ({ app, sessionID, session }) => app.patchSession(sessionID, { pinned: !session?.pinned }) },
  info: { run: ({ app }) => app.openInspector("context") },
  fork: { run: ({ app, sessionID }) => app.forkSession(sessionID) },
  title: { args: true, usage: "/title <new-title>", run: ({ app, sessionID, session, args, palette }) => {
    const title = palette ? window.prompt("Session title", session?.title || "") : args;
    return title === null ? undefined : app.patchSession(sessionID, { title });
  } },
  "regenerate-title": { run: async ({ app, sessionID }) => {
    app.pendingNotice("Regenerating title…");
    const updated = await app.regenerateTitle(sessionID);
    if (updated) app.notice(`Title updated to “${updated.title}”.`);
  } },
  rewind: { run: ({ app, sessionID }) => { if (!app.openRewind(sessionID)) app.notice("Stop the current turn before going back."); } },
  tree: { run: ({ app }) => app.openInspector("tree") },
  tools: { run: ({ app }) => app.openInspector("tools") },
  mcp: { args: true, run: ({ app, args }) => app.openInspector("mcp", args ? { serverName: args.split(/\s+/)[0] } : {}) },
  queue: { run: ({ app }) => { app.focusQueueEditor(); } },
  ps: { run: ({ app }) => app.openInspector("process") },
};

async function runSkill({ app, sessionID, draftID, directory, args, palette }) {
  if (palette) return app.openInspector("skills");
  const [skillName, prompt] = splitFirstArgument(args);
  if (!skillName) {
    app.notice("Usage: /skill <name> [prompt]");
    return false;
  }
  if (sessionID) {
    await app.tools.activateSkill(sessionID, skillName, prompt || null);
    await app.queue.refresh(sessionID);
  } else {
    const available = await app.tools.findSkills(directory, skillName);
    if (!available.some((skill) => skill.name === skillName)) {
      app.notice(`Unknown skill: ${skillName}`);
      return false;
    }
    const createdID = await app.drafts.createSession(draftID, { titleText: prompt ? null : `Use ${skillName}` });
    try { await app.tools.activateSkill(createdID, skillName, prompt || null); }
    finally { await app.drafts.finish(draftID, createdID); }
  }
  app.notice(`Activated skill: ${skillName}`);
}

/** Runs `text` when it is a command. `clear: false` in the answer keeps the prompt as it is. */
export async function runSlashCommand(app, text, { sessionID = null, draftID = null, directory = "" } = {}) {
  const parsed = parseSlashCommand(text);
  if (!parsed) return { handled: false };
  const { args } = parsed;
  const name = parsed.name === "?" ? "shortcuts" : parsed.name;
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
  const refuse = (message) => {
    app.notice(message);
    return { handled: true, clear: false };
  };
  if (!sessionID && !command?.draft) return refuse(`/${name} is available after a session starts.`);
  if (!command) return refuse(`Unknown command: /${name}`);
  if ((args && !command.args) || (!args && command.usage)) return refuse(`Usage: ${command.usage || (parsed.name === "?" ? "?" : `/${name}`)}`);
  rememberCommand(name);
  const result = await command.run({ app, sessionID, draftID, directory, args, session: store.getState().sessions[sessionID] });
  if (result === false) return { handled: true, clear: false };
  return { handled: true, ...(result?.action ? { action: result.action } : {}) };
}

/** Runs a command chosen in the palette, which has no text to go with it. */
export async function runPaletteCommand(app, { name }) {
  const sessionID = store.getState().ui.selectedSessionID;
  const command = COMMANDS[name];
  app.togglePalette(false);
  if (!sessionID && !["new", "shortcuts"].includes(name)) return app.notice("Select a session first.");
  await command?.run({ app, sessionID, args: "", palette: true, session: store.getState().sessions[sessionID] });
}

function parseSlashCommand(text) {
  const trimmed = String(text || "").trim();
  if (trimmed === "?") return { name: "?", args: "" };
  if (!trimmed.startsWith("/") || trimmed.includes("\n")) return null;
  const [name, args] = splitFirstArgument(trimmed.slice(1));
  return { name: name.toLowerCase(), args };
}

function splitFirstArgument(value) {
  const trimmed = String(value || "").trim();
  const separator = trimmed.search(/\s/);
  return separator < 0 ? [trimmed, ""] : [trimmed.slice(0, separator), trimmed.slice(separator).trim()];
}
