// A command the user ran with `!`. The daemon stores it as an ordinary message the model can read.
export const SHELL_MARK = "I ran a shell command:";

/** The command to run when `text` is one, or null. */
export function shellCommand(text) {
  const value = String(text || "");
  return value.startsWith("!") && value.slice(1).trim() ? value.slice(1).trim() : null;
}

/** The parts of a stored command message, or null for any other text. */
export function parseShellRun(text) {
  const match = String(text || "").match(/^I ran a shell command:\n```sh\n([\s\S]*?)\n```\n(?:It printed nothing\.|Output:\n(`{3,})\n([\s\S]*)\n\2)(?:\n([^\n]*))?$/);
  return match ? { command: match[1], output: match[3] || "", status: match[4] || "" } : null;
}
