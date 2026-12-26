const fs = require("node:fs");
const { chromium, firefox } = require(process.env.PLAYWRIGHT_CORE || process.env.HOME + "/.local/share/byoke/node_modules/playwright-core");
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

(async () => {
  const chrome = process.argv[2] !== "firefox";
  const browser = await (chrome ? chromium.launch({ channel: "chrome", chromiumSandbox: true }) : firefox.launch());
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  // UI_ROOT is what `gen_assets.py --out` wrote. It shows an edit without a new build.
  if (process.env.UI_ROOT) await context.route(/\/(assets|session)\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = process.env.UI_ROOT + (path.startsWith("/session/") ? "/index.html" : path);
    const type = { js: "text/javascript", css: "text/css", html: "text/html" }[file.split(".").pop()];
    return type && !path.startsWith("/api") && fs.existsSync(file) ? route.fulfill({ body: fs.readFileSync(file), contentType: type }) : route.continue();
  });
  const out = {};
  try {
    const load = async (page) => {
      const from = performance.now();
      await page.goto(process.env.UI_URL, { waitUntil: "commit" });
      await page.waitForFunction(() => document.body?.textContent.includes("Turn 59.") && document.querySelectorAll(".session-card").length > 20, null, { polling: "raf" });
      return performance.now() - from;
    };
    const loads = [];
    for (let i = 0; i < 4; i += 1) {
      const page = await context.newPage();
      loads.push(await load(page));
      if (i === 0) out.requests = await page.evaluate(() => performance.getEntriesByType("resource").length);
      await page.close();
    }
    out["first load ms"] = loads[0];
    out["next load ms"] = median(loads.slice(1));

    const page = await context.newPage();
    await load(page);
    await page.waitForTimeout(600);
    const switches = await page.evaluate(async () => {
      const row = (title) => [...document.querySelectorAll(".session-card")].find((node) => node.textContent.includes(title));
      const seen = async (text) => { while (!document.querySelector(".timeline")?.textContent.includes(text)) await new Promise(requestAnimationFrame); };
      const times = [];
      for (let i = 0; i < 16; i += 1) {
        const [title, text] = i % 2 ? ["The long one", "Turn 59."] : ["The other one", "Another long session"];
        const from = performance.now();
        row(title).click();
        await seen(text);
        if (i > 1) times.push(performance.now() - from);
        await new Promise((done) => setTimeout(done, 60));
      }
      return times;
    });
    out["switch ms"] = median(switches);

    const session = chrome ? await context.newCDPSession(page) : null;
    if (session) await session.send("Performance.enable");
    const busy = async () => Object.fromEntries((await session.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const cost = async (name, work) => {
      const before = session && await busy();
      await work();
      if (!session) return;
      const after = await busy();
      out[`${name} script ms`] = (after.ScriptDuration - before.ScriptDuration) * 1000;
      out[`${name} layout ms`] = (after.LayoutDuration + after.RecalcStyleDuration - before.LayoutDuration - before.RecalcStyleDuration) * 1000;
    };
    const input = page.locator("textarea.composer-input");
    await cost("type 60 keys", () => input.pressSequentially("The quick brown fox jumps over the lazy dog and runs away now", { delay: 15 }));
    out["key to paint ms"] = await page.evaluate(async () => {
      const node = document.querySelector("textarea.composer-input");
      const times = [];
      for (let i = 0; i < 20; i += 1) {
        const from = performance.now();
        node.setRangeText("x", node.value.length, node.value.length, "end");
        node.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
        document.body.offsetHeight;
        times.push(performance.now() - from);
        await new Promise(requestAnimationFrame);
      }
      return times.sort((a, b) => a - b)[10];
    });
    await cost("scroll", () => page.evaluate(async () => {
      const node = document.querySelector(".timeline");
      for (let i = 0; i < 60; i += 1) { node.scrollTop -= 120; await new Promise(requestAnimationFrame); }
    }));
    await input.fill("");
    await page.locator(".session-card", { hasText: "The other one" }).click();
    await cost("turn with 40 tools", async () => {
      await input.fill("go");
      await input.press("Enter");
      await page.getByText("Streamed at last.").waitFor({ timeout: 30000 });
      await page.waitForTimeout(400);
    });
    for (const [name, value] of Object.entries(out)) console.log(`${name.padEnd(28)} ${value >= 100 ? value.toFixed(0) : value.toFixed(1)}`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error.message); process.exit(1); });
