import assert from "node:assert/strict";
import test from "node:test";
import { delegateTaskFromResult } from "../../pkg/daemon/web/assets/js/session/delegate-link.js";
import { artifactDocument } from "../../pkg/daemon/web/assets/js/session/artifact-document.js";
import { FRAME_SANDBOX } from "../../pkg/daemon/web/assets/js/session/document.js";
import { toolPresentation } from "../../pkg/daemon/web/assets/js/session/tool-presentation.js";
import { sidebarSessionGroups } from "../../pkg/daemon/web/assets/js/state/session-order.js";

const sessions = {
  main: { id: "main", title: "Main" },
  child: { id: "child", title: "Child", parentSessionID: "main" },
  grandchild: { id: "grandchild", title: "Grandchild", parentSessionID: "child" },
};
const state = (selectedSessionID, ui = {}) => ({
  sessions, sessionOrder: ["grandchild", "child", "main"], archivedOrder: ["child"], delegation: {},
  ui: { selectedSessionID, ...ui },
});

test("delegates never get a sidebar row, even before any task list loads", () => {
  const groups = sidebarSessionGroups(state("main"));
  assert.deepEqual([groups.pinned, groups.inbox, groups.archived], [[], ["main"], []]);
  assert.deepEqual(sidebarSessionGroups(state("main", { search: "c", searchResults: ["child", "main"] })).search, ["main"]);
});

test("an open delegate highlights the session it belongs to", () => {
  assert.equal(sidebarSessionGroups(state("child")).selectedID, "main");
  assert.equal(sidebarSessionGroups(state("grandchild")).selectedID, "main");
});

test("a delegate receipt becomes a task of the session that started it", () => {
  const receipt = { sessionID: "child", childSessionID: "child", taskID: "task_1", title: "Check", status: "running", selection: { provider: "p", model: "m" } };
  const task = delegateTaskFromResult("main", "delegate_task", "completed", JSON.stringify(receipt));
  assert.equal(task.parentSessionID, "main");
  assert.equal(task.model.model, "m");
  assert.equal(delegateTaskFromResult("child", "delegate_task", "completed", receipt), null);
  assert.equal(delegateTaskFromResult("main", "delegate_task", "completed", { error: { message: "no" } }), null);
  assert.equal(delegateTaskFromResult("main", "task_status", "completed", receipt), null);
});

test("an artifact may use the network but never byoke's own origin", () => {
  const page = artifactDocument("<p>Hi</p>", { appearance: "dark", colors: { background: "</script><b>" }, paintID: "1" });
  assert.doesNotMatch(page, /Content-Security-Policy/);
  assert.match(FRAME_SANDBOX, /allow-scripts/);
  assert.doesNotMatch(FRAME_SANDBOX, /allow-same-origin|allow-top-navigation/);
  // Theme values cannot break out of their script.
  assert.ok(!page.includes("</script><b>"));
  assert.ok(page.endsWith("<p>Hi</p>"));
});

test("tool rows describe byoke's own tools", () => {
  assert.equal(toolPresentation("html_preview", { width: 900, appearance: "light" }).target, "light · 900 px");
  assert.equal(toolPresentation("image_generation", { prompt: "A fox" }).target, "A fox");
  assert.equal(toolPresentation("command_exec", { cmd: "ls" }, { error: { message: "denied" } }, "failed").error, "denied");
});
