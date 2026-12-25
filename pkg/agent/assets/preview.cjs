// Input is JSON on a private pipe, never a command or file supplied by the model.
const { chromium } = require(process.env.HOME + "/.local/share/byoke/node_modules/playwright-core");
const { createInterface } = require("node:readline");
createInterface({ input: process.stdin }).once("line", async (line) => {
  let browser;
  try {
    const { html, width, appearance } = JSON.parse(line);
    browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true, timeout: 12000 });
    const page = await browser.newPage({
      viewport: { width, height: 200 },
      colorScheme: appearance,
      offline: true,
    });
    await page.route("**/*", (route) =>
      route.request().url() === "https://preview.invalid/"
        ? route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
        : route.abort(),
    );
    await page.goto("https://preview.invalid/");
    const logs = [];
    const log = (s) => {
      if (logs.length < 20) logs.push(s.slice(0, 500));
    };
    page.on("console", (m) => log(m.text()));
    page.on("pageerror", (e) => log(e.message));
    await page.setContent(
      '<style>*{margin:0;border:0}iframe{display:block;width:100%;height:100vh}</style><iframe sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>',
    );
    await page.evaluate(
      (src) =>
        new Promise((resolve) => {
          const frame = document.querySelector("iframe");
          frame.onload = () => resolve();
          frame.srcdoc = src;
        }),
      documentSource(html, appearance),
    );
    await page.waitForTimeout(300);
    const frame = page.frames()[1];
    const contentHeight = await frame.evaluate(() =>
      Math.ceil(
        document.body.getBoundingClientRect().bottom +
          parseFloat(getComputedStyle(document.body).marginBottom),
      ),
    );
    await page.setViewportSize({ width, height: Math.max(120, Math.min(2000, contentHeight)) });
    const png = await page.screenshot({ type: "png", animations: "disabled", timeout: 5000 });
    if (png.length > 2500000) throw Error("Preview too large");
    process.stdout.write(JSON.stringify({ contentHeight, logs, png: png.toString("base64") }));
  } catch (e) {
    process.exitCode = 1;
  } finally {
    await browser?.close();
    process.stdin.destroy();
  }
});
