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
    await page.getByRole("button", { name: "Switch appearance" }).click();
    await page.reload();
    await frame.waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await page.locator(".cold-choice input").isChecked(), false);
    assert.deepEqual(errors, []);
    console.log("Sandbox, resize, delegate result, appearance and opt-out survived reload");
  } finally {
    await browser.close();
  }
})();
