const assert = require("node:assert/strict");
const modules = process.env.PLAYWRIGHT_CORE || process.env.HOME + "/.local/share/byoke/node_modules/playwright-core";
const { chromium } = require(modules);

(async () => {
  const browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url().replace(/#.*/, "")}`); });
    page.setDefaultTimeout(7500);
    const shot = (name) => process.env.UI_SHOT && page.screenshot({ path: process.env.UI_SHOT.replace(".png", `-${name}.png`) });
    const composer = page.locator("textarea.composer-input");
    const rows = page.locator(".sidebar .session-card");
    await page.route("https://cdn.test/**", (route) => route.fulfill({ contentType: "text/plain", body: "page" }));
    await page.goto(process.env.UI_URL);

    // Model HTML runs sandboxed at its own height.
    const frame = page.locator(".inline-html iframe");
    await page.waitForFunction(() => {
      const node = document.querySelector(".inline-html iframe");
      return node?.style.height === "322px" && node.dataset.ready === "true";
    });
    assert.doesNotMatch(await frame.getAttribute("sandbox"), /allow-same-origin/);
    assert.equal(await page.frameLocator(".inline-html iframe").locator("#sample").innerText(), "Example");
    const sample = page.frameLocator(".inline-html iframe").locator("#sample");
    await page.frameLocator(".inline-html iframe").locator('#sample[data-cdn="loaded"][data-local="local"][data-parent="refused"]').waitFor();
    // Links open beside the conversation.
    const popup = page.waitForEvent("popup");
    await sample.evaluate((node) => node.insertAdjacentHTML("afterend", '<a id="link" href="https://cdn.test/page">Link</a>'));
    await page.frameLocator(".inline-html iframe").locator("#link").click();
    await (await popup).close();
    await page.reload();
    await sample.waitFor();
    await page.locator(".inline-html__expand").press("Enter");
    await page.locator(".inline-html-dialog[open]").waitFor();
    await page.keyboard.press("Escape");

    // One valid diagram becomes an inert image. Invalid source stays readable.
    const viewer = page.locator(".mermaid-viewer");
    await viewer.waitFor({ timeout: 15000 });
    assert.equal(await viewer.count(), 1);
    assert.equal((await page.locator("pre code.language-mermaid").innerText()).trim(), "not a diagram");
    await viewer.hover();
    await viewer.getByRole("button", { name: "Zoom in" }).click();
    assert.equal(await viewer.locator(".mermaid-viewer__zoom").innerText(), "125%");
    assert.ok(await page.locator(".katex").count(), "inline math renders");

    // The idle compaction choice belongs to the session.
    const cold = page.locator(".cold-compaction");
    // Its model is chosen beside it, for the next message only.
    await cold.getByText("Only this message uses this compaction model.").waitFor();
    await cold.locator(".model-picker__trigger").click();
    await page.getByRole("option", { name: /Summarizer endpoint|summarizer/ }).first().click();
    await cold.getByText("Conversation context will be sent to local for compaction").waitFor();
    assert.match(await page.locator(".composer-meta-row .model-picker__trigger").innerText(), /DeepSeek/);
    await shot("cold");
    await cold.locator("input[type=checkbox]").uncheck();

    // Settings sit in the sidebar footer and share config.json with the terminal.
    const settings = page.locator(".sidebar__footer [data-settings-opener]");
    await settings.click();
    const dialog = page.locator(".settings-dialog");
    await dialog.getByRole("button", { name: "Capabilities" }).click();
    await dialog.getByLabel("Policy for web.search").selectOption("deny");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await dialog.getByText("Global settings saved.").waitFor();
    await shot("settings");
    await dialog.getByRole("button", { name: "Appearance" }).click();
    await dialog.getByLabel("Light", { exact: true }).check();
    await dialog.getByLabel("Nord", { exact: true }).check();
    await shot("appearance");
    await page.keyboard.press("Escape");
    await page.reload();
    await frame.waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await page.locator("html").getAttribute("data-color-theme"), "nord");
    assert.equal(await page.locator(".cold-compaction input[type=checkbox]").isChecked(), false);

    // A delegate shows in the chat and the panel, never as a sidebar session.
    await composer.fill("delegate it");
    await page.keyboard.press("Enter");
    const link = page.locator(".delegate-link").filter({ hasText: "From chat" });
    await link.filter({ hasText: "Completed" }).waitFor({ timeout: 15000 });
    await shot("chat");
    await page.getByRole("button", { name: /^Delegates/ }).click();
    const panel = page.locator(".delegates-dialog");
    await panel.getByRole("button", { name: /^Finished/ }).click();
    const task = panel.locator(".delegate-row").filter({ hasText: "From chat" });
    await task.getByRole("button", { name: "Read result" }).click();
    assert.match(await panel.locator(".task-result pre").innerText(), /\S/);
    assert.equal(await panel.locator("textarea").count(), 0);
    await shot("delegates");
    // Losing focus must not send Escape to the page behind the dialog.
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Escape");
    assert.equal(await panel.count(), 0);
    assert.equal(await rows.count(), 1);
    await link.click();
    await page.waitForURL(/session\/(?!demo)/);
    await page.locator(".session-title-parent").waitFor();
    assert.equal(await rows.count(), 1);
    assert.match(await page.locator(".sidebar .is-selected").innerText(), /Example/);
    await page.locator(".session-title-parent").click();
    await page.waitForURL(/session\/demo/);

    // Two-line rows with the rest on hover.
    await page.mouse.move(900, 400);
    assert.ok((await rows.first().boundingBox()).height < 62);
    await rows.first().hover();
    const details = page.locator(".session-details:popover-open");
    await details.waitFor();
    assert.match(await details.innerText(), /Folder[\s\S]*Model[\s\S]*Branch/);
    await page.mouse.move(900, 400, { steps: 8 });
    await details.waitFor({ state: "hidden" });

    // The inspector keeps byoke's usage and request history.
    await page.locator("[data-inspector-opener]").click();
    await page.getByText("Context and session info", { exact: true }).click();
    const history = page.locator(".request-history");
    await history.getByText(/Including delegates/).waitFor();
    await history.locator("input").fill("html_render");
    await history.locator("summary").filter({ hasText: /assistant/ }).first().click();
    assert.match(await history.innerText(), /html_render/);
    await page.keyboard.press("Escape");

    // Stop ends the running turn and the next message still runs.
    await composer.fill("slow one");
    await page.keyboard.press("Enter");
    const stop = page.locator(".composer-stop-button");
    await stop.click();
    await stop.waitFor({ state: "detached" });
    await composer.fill("again");
    await page.keyboard.press("Enter");
    await page.getByText("After stopping").waitFor();
    assert.deepEqual(errors, []);
    console.log("Artifacts, diagrams, settings, themes, delegates, inspector and stop passed");
  } finally {
    await browser.close();
  }
})();
