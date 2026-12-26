const assert = require("node:assert/strict");
const { chromium } = require(process.env.HOME + "/.local/share/byoke/node_modules/playwright-core");

(async () => {
  const browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(7500);
    await page.goto(process.env.UI_URL);
    const frame = page.locator(".artifact iframe");
    await page.waitForFunction(() => document.querySelector(".artifact iframe")?.height === "322");
    assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
    assert.equal(await page.frameLocator(".artifact iframe").locator("#sample").innerText(), "Example");
    await page.locator(".cold-choice input").uncheck();
    await page.getByRole("button", { name: "Delegates", exact: true }).first().click();
    await page.locator(".collab textarea").fill("Review");
    await page.locator(".send-work").click();
    await page.locator(".collab label input").check();
    await page.getByRole("button", { name: "Result", exact: true }).click();
    assert.equal(await page.locator(".collab pre").innerText(), "Child result");
    await page.keyboard.press("Escape");
    const row = page.locator(".sidebar .session-card").first();
    assert.ok((await row.boundingBox()).height < 62);
    await row.hover();
    const details = page.locator(".session-details:popover-open");
    await details.waitFor();
    assert.match(await details.innerText(), /Folder[\s\S]*Model[\s\S]*Branch/);
    const popup = await details.boundingBox();
    const card = await row.boundingBox();
    assert.ok(popup.x >= card.x + card.width);
    if (process.env.UI_SHOT) await page.screenshot({ path: process.env.UI_SHOT });
    await page.mouse.move(900, 20, { steps: 8 });
    await details.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Appearance" }).click();
    await page.getByRole("button", { name: "Light", exact: true }).click();
    await page.getByRole("button", { name: "Nord", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.reload();
    await frame.waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await page.locator("html").getAttribute("data-color-theme"), "nord");
    assert.equal(await page.locator(".cold-choice input").isChecked(), false);
    await page.locator("[data-inspector-opener]").click();
    await page.getByText("Context and session info", { exact: true }).click();
    const history = page.locator(".request-history");
    await history.getByText(/Including delegates/).waitFor();
    await history.locator("input").fill("html_render");
    await history.locator("summary").filter({ hasText: /assistant/ }).first().click();
    assert.match(await history.innerText(), /html_render/);
    assert.deepEqual(errors, []);
    console.log("Sandbox, resize, delegate result, appearance and opt-out survived reload");
  } finally {
    await browser.close();
  }
})();
