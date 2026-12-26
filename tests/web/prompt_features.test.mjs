import assert from "node:assert/strict";
import test from "node:test";

const js = new URL("../../pkg/daemon/web/assets/js/", import.meta.url);
const { expandPastes, foldPaste, pasteLabelLength } = await import(new URL("lib/pastes.js", js));
const { installKeybindings } = await import(new URL("lib/keyboard.js", js));
const { fileCompletionItems, fileMentionContext } = await import(new URL("session/file-mentions.js", js));
const { parseShellRun, shellCommand } = await import(new URL("session/shell-run.js", js));
const { rewindMove, rewindStops } = await import(new URL("session/rewind-logic.js", js));
const { rememberCommand, recentCommands } = await import(new URL("state/recent-commands.js", js));

test("long pastes fold, come back, and are erased whole", () => {
  assert.equal(foldPaste("short"), null);
  const text = "row\n".repeat(30);
  const label = foldPaste(text);
  assert.equal(label, "[Pasted #1 · 30 lines]");
  assert.equal(foldPaste(text), label);
  assert.equal(foldPaste("x".repeat(2001)), "[Pasted #2 · 2001 characters]");
  assert.equal(expandPastes(`a ${label} b [Pasted #9 · 3 lines]`), `a ${text} b [Pasted #9 · 3 lines]`);
  assert.equal(pasteLabelLength(`a ${label}`), label.length);
  assert.equal(pasteLabelLength("a [Pasted #9 · 3 lines]"), 0);
});

test("file mentions rank names before folders and quote spaces", () => {
  assert.equal(fileMentionContext("mail a@b", 8), null);
  const context = fileMentionContext("see @pain now", 9);
  assert.deepEqual(context, { kind: "file", token: "pain", replaceStart: 4, replaceEnd: 9 });
  const files = ["paint/readme.md", "src/painter.js", "p/a/i/n.txt", "other.js", "my paint.md"];
  assert.deepEqual(fileCompletionItems(files, context).map((item) => item.path), ["src/painter.js", "my paint.md", "paint/readme.md", "p/a/i/n.txt"]);
  assert.equal(fileCompletionItems(["my paint.md"], context)[0].value, '@"my paint.md"');
  const [nested, top] = fileCompletionItems(["a/b/paint.md", "paint.txt"], context).sort((x, y) => y.path.length - x.path.length);
  assert.deepEqual([nested.label, nested.description, top.label, top.description], ["paint.md", "a/b", "paint.txt", ""]);
});

test("shell messages come apart again", () => {
  assert.equal(shellCommand("!ls -l"), "ls -l");
  assert.equal(shellCommand("! "), null);
  assert.deepEqual(parseShellRun("I ran a shell command:\n```sh\nls\n```\nOutput:\n````\n```\na\n````\nExit 1"), { command: "ls", output: "```\na", status: "Exit 1" });
  assert.deepEqual(parseShellRun("I ran a shell command:\n```sh\ntrue\n```\nIt printed nothing."), { command: "true", output: "", status: "" });
  assert.equal(parseShellRun("I ran a test"), null);
});

test("rewind stops at prompts and final answers, not at what is between them", () => {
  const item = (id, type, extra = {}, text = id) => ({ kind: "message", key: `message:${id}`, persisted: true, message: { id, type, content: [{ type: "text", text }], ...extra } });
  const items = [
    item("a", "user"),
    item("b", "assistant", { toolCalls: [{ id: "x" }] }),
    item("c", "assistant", { phase: "commentary" }),
    item("d", "assistant"),
    item("e", "user", { notification: "delegate_completion" }),
    item("f", "user", {}, "I ran a shell command:\n```sh\nls\n```\nIt printed nothing."),
    item("g", "user"),
    { ...item("h", "user"), persisted: false },
    item("i", "assistant"),
  ];
  assert.deepEqual(rewindStops(items, items.map((entry) => entry.message)), ["message:a", "message:d", "message:g"]);
  // An answer with something after it is worth going back to.
  assert.deepEqual(rewindStops(items, [...items.map((entry) => entry.message), { id: "z" }]).at(-1), "message:i");
  assert.deepEqual(["k", "ArrowDown", "g", "G", "PageUp", "x"].map((key) => rewindMove(key, 1, 4)), [0, 2, 0, 3, 0, null]);
});

test("the latest commands come first", () => {
  for (const name of ["tree", "model", "tree"]) rememberCommand(name);
  assert.deepEqual(recentCommands(), ["tree", "model"]);
});

test("one Escape stops, two while idle rewind, and a used one does neither", () => {
  let handler;
  globalThis.document = { addEventListener: (_, listener) => { handler = listener; }, removeEventListener() {} };
  const log = [];
  let running = true;
  installKeybindings({ escape: () => false, interrupt: () => running && log.push("stop"), rewind: () => log.push("rewind") });
  const press = (extra = {}) => handler({ key: "Escape", preventDefault() {}, ...extra });
  press({ defaultPrevented: true });
  assert.deepEqual(log, []);
  press();
  running = false;
  press();
  assert.deepEqual(log, ["stop"]);
  press();
  assert.deepEqual(log, ["stop", "rewind"]);
  press();
  press({ defaultPrevented: true });
  press();
  assert.deepEqual(log, ["stop", "rewind"]);
  delete globalThis.document;
});
