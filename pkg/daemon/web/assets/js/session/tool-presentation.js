import { delegateTitle, firstTitle } from "./delegation-logic.js";

const ICONS = {
  read: "eye", extract_file_context: "eye", view_img: "image", image_generation: "image", html_render: "image", html_preview: "image",
  command_exec: "terminal", python_exec: "terminal", process_read: "terminal", process_input: "terminal", process_cancel: "terminal",
  rg: "search", fd: "search", edit: "pencil", write: "pencil", apply_patch: "pencil",
  web_fetch: "globe", web_search: "globe", web_research: "globe", skill: "book", mcp_call: "plug", mcp_inspect: "plug",
  delegate_task: "robot", task_status: "robot", task_cancel: "robot", task_question: "robot", session_create: "robot", orchestrator_capabilities: "robot",
  thread_read: "chat", thread_send: "chat", thread_list: "chat",
};

function toolKind(name) { return String(name || "tool").split(/[.:/]/).at(-1).toLowerCase(); }

/** Whether the line for this tool shows the title of a session or delegate. */
export function namesSessions(name) { return ["robot", "chat"].includes(ICONS[toolKind(name)]); }

export function toolIcon(name) { return ICONS[toolKind(name)] || "tool"; }

// Chat shows the action; retained payloads belong in the tool inspector.
export function toolPresentation(name, rawArguments, rawResult, status, { sessions, tasks } = {}) {
  const kind = toolKind(name);
  const args = toolObject(rawArguments);
  const result = toolObject(rawResult);
  let target = "";
  if (kind === "apply_patch") {
    const paths = [...String(args.input || "").matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) => match[1].trim());
    const changes = Array.isArray(result.changes) ? result.changes : [];
    const files = [...new Set(paths.length ? paths : changes.map((change) => change?.path).filter(Boolean))];
    target = details(files.slice(0, 3).join(" · "), files.length > 3 ? `+${files.length - 3} files` : "");
  } else if (["process_read", "process_input", "process_cancel"].includes(kind)) {
    const ids = Array.isArray(args.sessions) ? args.sessions.map((session) => session?.session_id) : [args.session_id];
    const known = ids.filter((id) => Number.isInteger(id));
    target = details(known.length ? `${known.length > 1 ? "Processes" : "Process"} ${known.join(", ")}` : "",
      kind === "process_input" ? args.chars : "", args.until, numberOption(args.wait_ms, "ms wait"));
  } else if (kind === "command_exec") {
    target = details(args.cmd || (Array.isArray(args.argv) ? args.argv.join(" ") : ""),
      args.workdir ? `in ${args.workdir}` : "", args.mode);
  } else if (kind === "python_exec") {
    target = details(String(args.code || "").split(/\r?\n/).filter((line) => line.trim()).slice(0, 3).join("; "), args.mode);
  } else if (["read", "extract_file_context"].includes(kind)) {
    const range = kind === "read" && Number.isInteger(args.limit)
      ? `lines ${args.offset || 1}-${(args.offset || 1) + args.limit - 1}`
      : Number.isInteger(args.offset) ? `from line ${args.offset}` : "";
    target = details(args.path, range, numberOption(args.max_chars, "chars"));
  } else if (kind === "html_preview") {
    target = details(args.title, args.appearance || "dark", numberOption(args.width || 760, "px"));
  } else if (kind === "image_generation") {
    target = details(args.prompt, args.path);
  } else if (["rg", "fd"].includes(kind)) {
    const query = args.query || args.pattern || list(args.patterns);
    const paths = details(args.root_dir, list(args.paths));
    target = details(query, paths ? `in ${paths}` : "", args.mode,
      list(args.globs), list(args.types), numberOption(args.limit, "results"));
  } else if (kind === "skill") {
    target = list(args.load);
  } else if (kind === "thread_read") {
    const title = firstTitle(sessions?.[args.session_id]?.title);
    target = title || (args.session_id ? "Conversation" : "Inbox");
  } else if (kind === "thread_send") {
    const title = firstTitle(sessions?.[args.session_id]?.title);
    target = details(args.session_id ? `To ${title || "a session"}` : "", args.text);
  } else if (["thread_list", "session_create"].includes(kind)) {
    target = details(args.title || args.prompt || args.search || "Sessions", args.directory,
      modelLabel(args.target));
  } else if (["task_status", "task_cancel", "task_question"].includes(kind)) {
    const task = tasks?.find((item) => item?.taskID === args.task_id)
      || (result.taskID === args.task_id && args.task_id ? result : null);
    target = details(task ? delegateTitle(task, sessions?.[task.childSessionID]?.title) : args.task_id ? "Delegated task" : "Recent tasks", args.reason,
      args.question_id ? `Question ${args.question_id}` : "", list(args.answers));
  } else if (kind === "delegate_task") {
    const task = result;
    target = details(firstTitle(sessions?.[task.childSessionID]?.title, task.childSessionTitle, task.title, args.title), args.task, args.role,
      modelLabel(args.target), args.directory);
  } else if (kind === "orchestrator_capabilities") {
    target = details(args.provider || "Available models", args.search, args.directory);
  } else if (kind === "mcp_inspect") {
    target = details(args.server || "Configured servers", args.query);
  } else if (kind === "mcp_call") {
    const input = toolObject(args.arguments);
    target = [args.server && args.tool ? `${args.server} / ${args.tool}` : args.tool,
      input.path || input.query || input.url || input.name].filter(Boolean).join(" · ");
  } else {
    target = details(args.path || args.query || args.url || args.title || args.question || args.task || args.text || args.name,
      args.caption, args.directory, args.mode);
  }
  const failure = status === "failed" ? toolFailure(result, rawResult) : "";
  return {
    name: kind.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
    target: toolText(target, 1024),
    // Some tools answer a missing file with only its path.
    error: failure && failure === toolText(target, 110) ? "Failed" : failure,
  };
}

function details(...values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value.trim()))].join(" · ");
}

function list(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").slice(0, 6).join(" · ") : "";
}

function numberOption(value, unit) {
  return Number.isInteger(value) ? `${value} ${unit}` : "";
}

function modelLabel(value) {
  const target = toolObject(value);
  return [target.provider, target.model, target.reasoning_effort].filter((part) => typeof part === "string" && part).join(":");
}

function toolObject(value) {
  if (typeof value === "string") {
    if (value.length > 128 * 1024) return {};
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function toolFailure(result, raw) {
  if (result.timed_out === true || result.reason === "deadline") return "Timed out";
  const error = typeof result.error === "string" ? result.error : result.error?.message;
  const message = toolText(error || result.message, 110);
  if (message) return message;
  const exit = result.exit_code ?? result.exitCode ?? result.returncode;
  if (Number.isInteger(exit) || typeof exit === "string" && /^-?\d+$/.test(exit)) return `Exit ${exit}`;
  return typeof raw === "string" && !/^[\s]*[\[{]/.test(raw) ? toolText(raw, 110) : "";
}

function toolText(value, limit) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? text.slice(0, limit - 1) + "…" : text;
}
