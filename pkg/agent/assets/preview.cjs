// Input is JSON on a private pipe, never a command or file supplied by the model.
const { chromium } = require(process.env.HOME + "/.local/share/byoke/node_modules/playwright-core");
const { createInterface } = require("node:readline");
createInterface({ input: process.stdin }).once("line", async (line) => {
  let browser;
  try {
    const { html, width, appearance } = JSON.parse(line);
    browser = await chromium.launch({
      channel: "chrome",
      chromiumSandbox: true,
      timeout: 12000,
      // Chrome asks a person before a page may call local services. Nobody is here to answer.
      args: ["--disable-features=LocalNetworkAccessChecks"],
    });
    const page = await browser.newPage({
      viewport: { width, height: 200 },
      colorScheme: appearance,
    });
    // The conversation is served from this machine too, so local services answer the same way.
    await page.route("http://localhost/", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.goto("http://localhost/");
    await page.unroute("http://localhost/");
    const logs = [];
    const log = (s) => {
      if (logs.length < 20) logs.push(s.slice(0, 500));
    };
    page.on("console", (m) => log(m.text()));
    page.on("pageerror", (e) => log(e.message));
    page.on("requestfailed", (r) => log("Failed to load " + r.url()));
    page.on("response", (r) => r.status() >= 400 && log("HTTP " + r.status() + " " + r.url()));
    await page.setContent(
      `<style>*{margin:0;border:0}iframe{display:block;width:100%;height:100vh}</style><iframe sandbox="${FRAME_SANDBOX}" referrerpolicy="no-referrer"></iframe>`,
    );
    await page.evaluate(
      (src) =>
        new Promise((resolve) => {
          const frame = document.querySelector("iframe");
          frame.onload = () => resolve();
          setTimeout(resolve, 8000);
          frame.srcdoc = src;
        }),
      documentSource(html, appearance),
    );
    // Charts often draw after their library or data arrives.
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => log("Still loading after 4 seconds"));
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
