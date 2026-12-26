const assert = require("node:assert/strict");
const modules = process.env.PLAYWRIGHT_CORE || process.env.HOME + "/.local/share/byoke/node_modules/playwright-core";
const { chromium, firefox } = require(modules);

(async () => {
  const browser = await (process.argv[2] === "firefox" ? firefox.launch() : chromium.launch({ channel: "chrome", chromiumSandbox: true }));
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  try {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(9000);
    await page.goto(process.env.UI_URL);
    const input = page.locator("textarea.composer-input");
    const idle = () => page.locator(".composer-stop-button").waitFor({ state: "detached" });
    const shot = (name) => process.env.UI_SHOT && page.screenshot({ path: process.env.UI_SHOT.replace(".png", `-${name}.png`) });
    await input.waitFor();

    // A mention completes without sending.
    await input.pressSequentially("look at @pain");
    await page.getByRole("option", { name: "src/painter.txt" }).waitFor();
    await shot("files");
    await input.press("Enter");
    assert.equal(await input.inputValue(), "look at @src/painter.txt ");
    await input.press("Enter");
    await page.getByText("first answer").waitFor();
    await page.locator(".mermaid-viewer").waitFor({ timeout: 15000 });
    await idle();

    // A command runs without the model.
    await input.fill("!echo shell-$((20 + 22)); exit 3");
    await input.press("Enter");
    await page.locator(".shell-run__output", { hasText: "shell-42" }).waitFor();
    await page.locator(".shell-run__status", { hasText: "Exit 3" }).waitFor();
    await shot("shell");
    await idle();

    // One Escape stops a command.
    await input.fill("!sleep 30");
    await input.press("Enter");
    await page.locator(".composer-stop-button:enabled").waitFor();
    await input.press("Escape");
    await page.locator(".shell-run__status", { hasText: "Stopped" }).waitFor();
    await idle();

    // A long paste is one label, and Backspace takes it whole.
    const paste = () => input.evaluate((node) => {
      const data = new DataTransfer();
      data.setData("text/plain", "row\n".repeat(30));
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      node.dispatchEvent(event);
    });
    await input.fill("");
    await paste();
    await page.waitForFunction(() => /^\[Pasted #1 · 30 lines\]$/.test(document.querySelector("textarea.composer-input").value));
    await input.press("Backspace");
    await page.waitForFunction(() => document.querySelector("textarea.composer-input").value === "");
    await paste();
    await page.waitForFunction(() => document.querySelector("textarea.composer-input").value !== "");
    await input.press("Enter");
    await page.getByText("second answer").waitFor();
    await idle();

    // One Escape stops the turn. Two more, once idle, open the earlier prompts.
    await input.fill("slow one");
    await input.press("Enter");
    await page.locator(".composer-stop-button:enabled").waitFor();
    await page.waitForTimeout(600);
    await input.press("Escape");
    await idle();
    assert.equal(await page.locator(".rewind-dialog").count(), 0);
    await page.waitForTimeout(700);
    await input.press("Escape");
    await input.press("Escape");
    // The mark glides inside the conversation. Commands are passed over.
    const hint = page.locator(".rewind-hint");
    await hint.getByText("Edit this prompt").waitFor();
    const marked = async (text) => page.waitForFunction((want) => {
      const mark = document.querySelector(".rewind-marker")?.getBoundingClientRect();
      const row = [...document.querySelectorAll(".timeline-virtual-row")].find((node) => node.textContent.includes(want));
      const body = row?.querySelector(".turn__body")?.getBoundingClientRect();
      return mark && body && Math.abs(mark.top - body.top + 6) < 2 && mark.height > 20 && mark.height <= body.height + 14;
    }, text);
    await marked("slow one");
    await page.keyboard.press("k");
    await marked("second answer");
    await hint.getByText("Continue from this answer").waitFor();
    await page.keyboard.press("g");
    await marked("look at @src");
    await page.keyboard.press("j");
    await marked("first answer");
    await hint.getByText("3 later messages go").waitFor();
    await page.waitForTimeout(250);
    await shot("rewind");
    // Esc leaves everything, and the editor, as they were.
    await page.keyboard.press("Escape");
    await hint.waitFor({ state: "detached" });
    assert.equal(await input.inputValue(), "");
    await page.waitForTimeout(700);
    await input.press("Escape");
    await input.press("Escape");
    await marked("slow one");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await hint.getByText("Edit this prompt").waitFor();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    await shot("dissolve");
    await hint.waitFor({ state: "detached" });
    await page.getByText("second answer").waitFor({ state: "detached" });
    await page.waitForFunction(() => /^row\nrow/.test(document.querySelector("textarea.composer-input").value));
    assert.equal(await page.evaluate(() => document.activeElement?.className.includes("composer-input")), true);
    await input.fill("another way");
    await input.press("Enter");
    await page.getByText("branch answer").waitFor();
    await idle();
    // With the mouse: an answer keeps itself and leaves the editor empty.
    await input.fill("/rewind");
    await input.press("Enter");
    await marked("another way");
    await page.mouse.move(700, 300);
    await page.getByText("first answer").hover();
    await marked("first answer");
    await page.getByText("first answer").click();
    await page.getByText("another way").waitFor({ state: "detached" });
    await page.getByText("first answer").waitFor();
    assert.equal(await input.inputValue(), "");

    // The button at the top counts running delegates. Its dialog shows their step and opens them.
    const delegated = await page.request.post(new URL("/api/v1/session/demo/coordinate", process.env.UI_URL).href, {
      headers: { Authorization: `Bearer ${new URL(process.env.UI_URL).hash.slice("#token=".length)}` },
      data: { command: "/delegate", argument: "Check the parser" },
    });
    assert.equal(delegated.status(), 200);
    await page.getByRole("button", { name: "Delegates, 1 active" }).click();
    const row = page.locator(".delegate-row");
    await row.filter({ hasText: "Check the parser" }).waitFor();
    await row.filter({ hasText: "Command Exec sleep 5" }).waitFor();
    await shot("delegate");
    await row.getByRole("button", { name: /^Open child/ }).click();
    await page.getByText("Delegated task from demo").first().waitFor();
    await page.getByText("child done").first().waitFor();

    // It turns amber while a delegate waits for a permission.
    const api = (method, path, data) => page.request.fetch(new URL(`/api/v1/session/${path}`, process.env.UI_URL).href, {
      method, data, headers: { Authorization: `Bearer ${new URL(process.env.UI_URL).hash.slice("#token=".length)}` },
    });
    assert.equal((await api("PUT", "demo/client", { owner: "asks", kind: "acp", mode: "approval-required" })).status(), 200);
    assert.equal((await api("POST", "demo/task", { task: "Run something", clientID: "asks" })).status(), 200);
    await page.locator(".session-title-parent").click();
    const waiting = page.getByRole("button", { name: "Delegates, one needs an answer" });
    await waiting.waitFor();
    const colour = (node) => getComputedStyle(node).color;
    assert.notEqual(await waiting.evaluate(colour), await page.getByRole("button", { name: "Rename" }).first().evaluate(colour));
    await shot("waiting");
    assert.deepEqual(errors, []);
  } catch (error) {
    if (process.env.UI_SHOT) await page.screenshot({ path: process.env.UI_SHOT });
    throw error;
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
