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
    const shot = (name) => process.env.UI_SHOT && page.screenshot({ path: process.env.UI_SHOT.replace(".png", `-${name}.png`) });
    const input = page.locator("textarea.composer-input");
    const cite = page.getByRole("button", { name: "Cite", exact: true });
    const box = page.getByRole("dialog", { name: "Comment on the quote" });
    const first = page.locator(".turn--assistant", { hasText: "splits the header" });
    const top = async () => {
      for (let i = 0; i < 40 && !await first.count(); i += 1) {
        await page.locator(".timeline").evaluate((node) => { node.scrollTop = 0; });
        await page.waitForTimeout(80);
      }
      await first.waitFor();
      await first.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
    };
    // Drags from one end of a text to the other, as a hand would.
    const drag = async (from, to) => {
      const [a, b] = await first.evaluate((node, [start, end]) => {
        const at = (words, last) => {
          const walker = document.createTreeWalker(node.querySelector(".markdown"), NodeFilter.SHOW_TEXT);
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            const index = text.data.indexOf(words);
            if (index < 0 || text.parentElement.closest(".katex-mathml")) continue;
            const range = document.createRange();
            range.setStart(text, index);
            range.setEnd(text, index + words.length);
            const rect = range.getBoundingClientRect();
            return [last ? rect.right - 0.5 : rect.left + 1.5, rect.top + rect.height / 2];
          }
          throw new Error(`no ${words}`);
        };
        return [at(start, false), at(end, true)];
      }, [from, to]);
      await page.mouse.move(...a);
      await page.mouse.down();
      await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
      await page.mouse.move(...b, { steps: 4 });
      await page.mouse.up();
    };
    const marked = () => page.waitForFunction(() => CSS.highlights?.has("cited"));

    await page.goto(process.env.UI_URL);
    await input.waitFor();
    await top();
    await page.waitForFunction(() => document.querySelector(".katex"));

    // The button lands under the mouse. Esc puts it away.
    await drag("parser", "2");
    await cite.waitFor();
    await shot("button");
    assert.equal(await page.evaluate(() => { const b = document.querySelector(".cite-toolbar button").getBoundingClientRect(); return b.width > 40 && b.height > 20; }), true);
    await page.keyboard.press("Escape");
    await cite.waitFor({ state: "detached" });

    // A quote with a comment.
    await page.mouse.click(1200, 400);
    await drag("parser", "2");
    await cite.click();
    await box.waitFor();
    await marked();
    await page.keyboard.type("Why one?");
    await shot("comment");
    await page.keyboard.press("Enter");
    await box.waitFor({ state: "detached" });
    await page.locator(".citation-chip", { hasText: "Why one?" }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.className.includes("composer-input")), true);

    // One without, over two blocks. A click elsewhere closes the box.
    await drag("It splits", "length.");
    await cite.click();
    await box.waitFor();
    await page.mouse.click(1200, 400);
    await box.waitFor({ state: "detached" });
    const chips = page.locator(".citation-chip");
    assert.equal(await chips.count(), 2);
    // The mouse can also take a third, and Backspace in an empty prompt removes it.
    await drag("def parse", "line):");
    await cite.click();
    await page.keyboard.press("Escape");
    assert.equal(await chips.count(), 3);
    await input.press("Backspace");
    await page.waitForFunction(() => document.querySelectorAll(".citation-chip").length === 2);
    // They survive a reload.
    await page.reload();
    await chips.nth(1).waitFor();
    await input.fill("Explain both.");
    await shot("chips");
    await input.press("Enter");
    await page.getByText("cited answer").waitFor();
    assert.equal(await chips.count(), 0);

    // The sent quotes are cards that lead back, however far.
    const cards = page.locator(".quote-card");
    assert.equal(await cards.count(), 2);
    await shot("cards");
    assert.equal(await first.count(), 0);
    await cards.first().click();
    await first.waitFor();
    await marked();
    await page.waitForTimeout(300);
    await shot("source");
    const visible = await first.evaluate((node) => { const r = node.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; });
    assert.equal(visible, true);

    // With the keyboard: Tab reaches the button, and Ctrl+Enter sends from the comment. Esc in it does not stop a turn.
    await page.evaluate(() => {
      const item = [...document.querySelectorAll(".turn--assistant li")].find((node) => node.textContent.includes("checks the length"));
      getSelection().selectAllChildren(item);
    });
    await cite.waitFor();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await box.waitFor();
    await page.keyboard.type("slowly");
    await page.keyboard.press("Control+Enter");
    await page.locator(".composer-stop-button:enabled").waitFor();
    await page.locator(".turn--user", { hasText: "slowly" }).waitFor();
    assert.deepEqual(errors, []);
  } catch (error) {
    if (process.env.UI_SHOT) await page.screenshot({ path: process.env.UI_SHOT });
    throw error;
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
