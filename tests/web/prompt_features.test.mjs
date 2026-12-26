import assert from "node:assert/strict";
import test from "node:test";

const js = new URL("../../pkg/daemon/web/assets/js/", import.meta.url);
const { expandPastes, foldPaste, pasteLabelLength } = await import(new URL("lib/pastes.js", js));
const { installKeybindings } = await import(new URL("lib/keyboard.js", js));
const { fileCompletionItems, fileMentionContext } = await import(new URL("session/file-mentions.js", js));
const { parseShellRun, shellCommand } = await import(new URL("session/shell-run.js", js));
const { rewindMove, rewindStops } = await import(new URL("session/rewind-logic.js", js));
const { rememberCommand, recentCommands } = await import(new URL("state/recent-commands.js", js));
const { bareText, citationLabel, citationSource, citedPrompt, promptParts } = await import(new URL("lib/citations.js", js));
const { panelPosition } = await import(new URL("session/cite/selection.js", js));
const { mergeRecoveredDraft } = await import(new URL("session/composer/draft-recovery.js", js));
const { projectTimeline } = await import(new URL("session/timeline-projection.js", js));
const { sessionAfterSettling } = await import(new URL("state/session-order.js", js));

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

test("quotes go out as Markdown with their comments, and come apart again", () => {
  assert.equal(citedPrompt([], "hi"), "hi");
  const text = citedPrompt([{ id: "1", text: "one\n\ntwo", comment: " why? " }, { id: "2", text: "three" }], "And then?");
  assert.equal(text, "> one\n>\n> two\n\nwhy?\n\n> three\n\nAnd then?");
  assert.deepEqual(promptParts(text), [
    { quote: true, text: "one\n\ntwo" }, { quote: false, text: "why?" }, { quote: true, text: "three" }, { quote: false, text: "And then?" },
  ]);
  assert.equal(citedPrompt([{ id: "1", text: "only" }], " "), "> only");
  // Code and arrows are not quotes.
  assert.deepEqual(promptParts("```\n> x\n```\n>= 3"), [{ quote: false, text: "```\n> x\n```\n>= 3" }]);
  assert.equal(citationLabel({ text: "a\n b", comment: "" }), "a b");
  assert.equal(citationLabel({ text: "x".repeat(80) }), `${"x".repeat(64)}…`);
});

test("a quote is found in the reply it came from", () => {
  const reply = (key, text) => ({ kind: "message", key, message: { type: "assistant", content: [{ type: "text", text }] } });
  const items = [reply("a", "The **parser** reads [one line](https://e.com/x) at a time."), { kind: "message", key: "u", message: { type: "user", content: [{ type: "text", text: "the parser" }] } }, reply("b", "The parser again")];
  assert.equal(bareText("`a_b` **c**"), "abc");
  assert.equal(citationSource(items, { text: "parser reads one line at" }), "a");
  assert.equal(citationSource(items, { text: "The parser" }), "b");
  assert.equal(citationSource(items, { text: "The parser", source: "a" }), "a");
  assert.equal(citationSource(items, { text: "The parser" }, "u"), "a");
  assert.equal(citationSource(items, { text: "nothing like it" }), null);
});

test("the cite button lands under the mouse and stays inside the conversation", () => {
  const space = { size: { width: 80, height: 36 }, bounds: { left: 300, top: 50, right: 900, bottom: 700 }, screen: { width: 1000, height: 800 }, rect: { left: 400, top: 200, bottom: 240 } };
  assert.deepEqual(panelPosition({ ...space, point: { x: 500, y: 300 } }), { x: 482, y: 284 });
  assert.deepEqual(panelPosition({ ...space, point: { x: 895, y: 300 } }), { x: 812, y: 306 });
  assert.deepEqual(panelPosition(space), { x: 400, y: 158 });
  assert.deepEqual(panelPosition({ ...space, under: true }), { x: 400, y: 246 });
  assert.deepEqual(panelPosition({ ...space, under: true, rect: { left: 400, top: 660, bottom: 690 } }), { x: 400, y: 618 });
  assert.deepEqual(panelPosition({ ...space, rect: { left: 400, top: 60, bottom: 90 } }), { x: 400, y: 96 });
});

test("a prompt that fails to send gives its quotes back", () => {
  const sent = [{ id: "1", text: "q" }];
  assert.deepEqual(mergeRecoveredDraft({ text: "", attachments: [] }, "t", [], [], sent), { text: "t", attachments: [], citations: sent });
  assert.deepEqual(mergeRecoveredDraft({ text: "new", attachments: [], citations: [{ id: "2", text: "r" }] }, "t", [], [], sent).citations.map((item) => item.id), ["1", "2"]);
});

test("tool calls of separate turns stay together when nothing was said between them", () => {
  const tool = (id) => [{ id, type: "assistant", content: null, toolCalls: [{ id: `call-${id}`, name: "read", arguments: "{}" }] }, { id: `${id}-result`, type: "tool", callID: `call-${id}`, result: "{}" }];
  const silent = (id, turnSummary = null) => ({ id, type: "assistant", content: null, toolCalls: [], turnSummary });
  const said = { id: "said", type: "assistant", content: [{ type: "text", text: "Done." }], toolCalls: [] };
  const { items } = projectTimeline({ messages: [...tool("a"), silent("x", { durationSeconds: 3 }), ...tool("b"), silent("y"), ...tool("c"), said] });
  assert.deepEqual(items.map((item) => [item.key, item.compact]), [["message:a", true], ["message:b", true], ["message:c", false], ["message:said", false]]);
  // A long turn still says how long it took.
  const long = projectTimeline({ messages: [...tool("a"), silent("x", { durationSeconds: 90 }), ...tool("b")] });
  assert.deepEqual(long.items.map((item) => item.kind), ["message", "summary", "message"]);
});

test("settling the open session leads to the one below it, or above the last", () => {
  const session = (id, extra = {}) => ({ id, title: id, location: { directory: id === "d" ? "/two" : "/one" }, ...extra });
  const state = (selectedSessionID, ui = {}) => ({
    sessions: { a: session("a"), b: session("b", { pinned: true }), c: session("c"), d: session("d"), old: session("old", { archivedAt: "2026-01-01" }) },
    sessionOrder: ["a", "b", "c", "d"], archivedOrder: ["old"], delegation: {}, ui: { selectedSessionID, sidebarSettledOpen: true, ...ui },
  });
  // The sidebar shows b, a, c, d.
  assert.equal(sessionAfterSettling(state("b"), "b"), "a");
  assert.equal(sessionAfterSettling(state("a"), "a"), "c");
  assert.equal(sessionAfterSettling(state("d"), "d"), "c");
  // Another project is not next, nor is a settled session.
  assert.equal(sessionAfterSettling(state("c", { sidebarProjectScope: "/one" }), "c"), "a");
  assert.equal(sessionAfterSettling(state("d", { search: "x", searchResults: ["d", "old"] }), "d"), null);
  // Settling one that is not open changes nothing.
  assert.equal(sessionAfterSettling(state("a"), "c"), null);
});
