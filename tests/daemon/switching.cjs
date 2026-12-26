const assert = require("node:assert/strict");
const modules = process.env.PLAYWRIGHT_CORE || process.env.HOME + "/.local/share/byoke/node_modules/playwright-core";
const { chromium } = require(modules);

(async () => {
  const browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    page.setDefaultTimeout(7500);
    const errors = [], requests = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (r) => { if (r.url().includes("/api/")) requests.push(r.url().replace(/^.*\/api\/v1\//, "")); });
    const row = (name) => page.locator(".sidebar .session-card").filter({ hasText: name });
    const open = async (name) => {
      await row(name).click();
      await page.locator(".session-header h1").filter({ hasText: name }).waitFor();
      await page.locator(".turn--assistant").first().waitFor();
    };
    const view = () => page.evaluate(() => {
      const node = document.querySelector(".timeline"), top = node.getBoundingClientRect().top;
      const seen = [...node.querySelectorAll(".timeline-entry[data-timeline-key]")].find((n) => n.getBoundingClientRect().bottom > top + 1);
      return { bottom: Math.round(node.scrollHeight - node.scrollTop - node.clientHeight), key: seen?.dataset.timelineKey, offset: Math.round(seen?.getBoundingClientRect().top - top) };
    });
    await page.goto(process.env.UI_URL);
    await page.locator(".turn--assistant").last().waitFor();
    await page.waitForTimeout(600);

    // Hovering reads the session once. Opening it neither reads it again nor restarts the event stream.
    requests.length = 0;
    await row("Long").hover();
    await page.waitForTimeout(200);
    assert.equal(requests.filter((r) => r.startsWith("session/long/message")).length, 1);
    await open("Long");
    await page.getByText("answer 39 of long").waitFor();
    await page.waitForTimeout(600);
    assert.equal(requests.filter((r) => r.startsWith("session/long/message?limit=50")).length, 1);
    assert.deepEqual(requests.filter((r) => /^(event|session\/active|session\?)/.test(r)), []);
    assert.ok((await view()).bottom <= 1, "opens at the latest message");
    assert.ok(await page.locator(".timeline-virtual-row").count() < 20, "draws only what is near");

    // The reading position survives a visit elsewhere.
    await page.mouse.move(800, 400);
    await page.mouse.wheel(0, -2500);
    await page.waitForTimeout(500);
    const before = await view();
    assert.ok(before.bottom > 500);
    await open("Short");
    await page.waitForTimeout(400);
    await open("Long");
    await page.waitForTimeout(500);
    const after = await view();
    assert.equal(after.key, before.key);
    assert.ok(Math.abs(after.offset - before.offset) <= 2, JSON.stringify([before, after]));

    // Scrolling up loads every older page, down to the first message.
    await page.mouse.move(800, 400);
    for (let i = 0; i < 60 && !(await page.getByText("answer 0 of long", { exact: true }).count()); i++) {
      await page.mouse.wheel(0, -4000);
      await page.waitForTimeout(80);
    }
    await page.getByText("answer 0 of long", { exact: true }).waitFor();
    await page.getByRole("button", { name: /Jump to latest/ }).click();
    await page.getByText("answer 39 of long").waitFor();

    // A session that changes in the background is current when it opens, prefetched or not.
    await open("Short");
    await page.request.post(new URL("/api/v1/session/long/prompt", process.env.UI_URL).href, { headers: { Authorization: `Bearer ${process.env.UI_TOKEN}` }, data: { prompt: { text: "one more" } } });
    await page.waitForTimeout(700);
    await open("Long");
    await page.getByText("the newest answer").waitFor();
    await row("Other").hover();
    await page.waitForTimeout(200);
    await page.request.post(new URL("/api/v1/session/other/prompt", process.env.UI_URL).href, { headers: { Authorization: `Bearer ${process.env.UI_TOKEN}` }, data: { prompt: { text: "one more" } } });
    await page.waitForTimeout(500);
    await open("Other");
    await page.getByText("after the prefetch").waitFor();

    // Rows still follow their own session.
    await page.request.patch(new URL("/api/v1/session/short", process.env.UI_URL).href, { headers: { Authorization: `Bearer ${process.env.UI_TOKEN}` }, data: { title: "Renamed" } });
    await row("Renamed").waitFor();
    assert.equal(await page.locator(".sidebar .is-selected").count(), 1);
    assert.match(await page.locator(".sidebar .is-selected").innerText(), /Other/);

    // Settling the open session opens the next one. A refusal comes back to it.
    const title = (name) => page.locator(".session-header h1").filter({ hasText: name }).waitFor();
    const settle = page.locator(".session-header").getByRole("button", { name: /^Settle/ }).first();
    await page.route("**/api/v1/session/other", (route) => route.request().method() === "PATCH"
      ? route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { code: "session_busy", message: "It is working." } }) }) : route.continue());
    await settle.click();
    await page.getByText("It is working.").first().waitFor();
    await title("Other");
    await page.unroute("**/api/v1/session/other");
    await settle.click();
    await title("Long");
    await page.getByText("the newest answer").waitFor();
    await row("Other").waitFor({ state: "detached" });
    // One that is not open settles where it is.
    await row("Renamed").hover();
    await page.getByRole("button", { name: "Settle Renamed" }).click();
    await row("Renamed").waitFor({ state: "detached" });
    await title("Long");
    // The last one has nowhere to go.
    await settle.click();
    await row("Long").waitFor({ state: "detached" });
    await title("Long");
    assert.deepEqual(errors, []);
    console.log("Prefetch, one event stream, reading position, older pages, background updates and settling passed");
  } finally {
    await browser.close();
  }
})();
