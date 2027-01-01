// 合成预设，宽屏编辑栏与手机弹窗均使用真实保存按钮。
import assert from "node:assert/strict";
import { chromium } from "playwright";
import fixture from "./fixtures/performance.cjs";

const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
try {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({ viewport: { width: mobile ? 390 : 1280, height: 900 }, isMobile: mobile, hasTouch: mobile });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const data = fixture({ size: 8, groupSize: 4, collapsed: false });
    data.prompts[2].content = "</thinking>";
    await page.route("**/zsx.json", route => route.fulfill({ json: data }));
    await page.goto("http://127.0.0.1:8765/test/site/index.html");
    await page.waitForFunction(() => !!window.__presetAtelier?.open);
    await page.evaluate(() => {
      SillyTavern.getContext().extensionSettings.presetAtelier.tkEach = true;
      window.__presetAtelier.open("organize");
    });
    const list = page.locator("[data-page=organize] .pa-list");
    const row = i => list.locator(`.pa-row[data-id="perf-${i}"]`);
    const form = page.locator(mobile ? ".pa-sheet-mask:not(.pa-out) .pa-sheet-edit" : "[data-page=organize] .pa-editpane");
    const save = async (content, name) => {
      await row(0).locator("[data-act=peek]").evaluate(b => b.click());
      if (name) await form.locator("[data-f=name]").fill(name);
      await form.locator("[data-f=content]").fill(content);
      await form.locator(mobile ? ".pa-sheet-actions .pa-btn-primary" : "[data-ep=save]").click();
      if (mobile) await form.waitFor({ state: "detached" });
    };
    const tokenSum = () => data.prompts.reduce((n,p,i) => n + (i % 3 === 1 ? 0 : [...p.content].length), 0);
    const waitTokens = async () => {
      const total = tokenSum();
      const group = total - [...data.prompts[5].content].length - [...data.prompts[6].content].length;
      await page.waitForFunction(({ total, group }) =>
        document.querySelector(".pa-gtk").textContent === String(group) &&
        document.querySelector("[data-tktotal]").textContent === `共 ${total} tk`, { total, group });
    };
    await waitTokens();
    if (!mobile) await row(0).evaluate(r => r.click());
    const sibling = await row(1).elementHandle();
    const old = await row(0).elementHandle();
    data.prompts[0].content = "{{addvar::正文改动::新内容}}";
    await save(data.prompts[0].content, "改名条目");
    assert.equal(await old.evaluate(x => x.isConnected), false);
    assert.equal(await row(0).locator(".pa-name").textContent(), "改名条目");
    assert.equal(await row(0).locator(".pa-chip").textContent(), "正文改动");
    if (!mobile) {
      assert.equal(await form.locator(".pa-editpane-head b").textContent(), "改名条目");
      assert.ok(await row(0).evaluate(x => x.matches(".pa-editing.pa-sel")));
    }
    await waitTokens();
    await page.evaluate(async () => {
      const c = SillyTavern.getContext();
      await c.eventSource.emit(c.eventTypes.PRESET_CHANGED, { apiId: "openai" });
    });
    assert.ok(await sibling.evaluate(x => x.isConnected), "普通保存及后续刷新均保留其他行");
    if (!mobile) await row(0).evaluate(r => r.click());
    await save("<thinking>");
    assert.equal(await row(1).locator(".pa-chip-cot").count(), 1);
    await save("普通正文");
    assert.equal(await row(1).locator(".pa-chip-cot").count(), 0);
    await page.locator("[data-g=undo]").click();
    assert.equal(await row(1).locator(".pa-chip-cot").count(), 1);
    if (!mobile) {
      assert.equal(await form.locator("[data-f=content]").inputValue(), "<thinking>");
      await form.locator("[data-ep=close]").click();
    }
    await page.locator("[data-page=organize] [data-tool=search]").click();
    await page.locator("[data-page=organize] .pa-find").fill("改名条目");
    await list.locator(".pa-qsum").waitFor();
    await save("<thinking>", "取消命中");
    assert.equal(await row(0).count(), 0);
    assert.deepEqual(errors, []);
    console.log("✓", mobile ? "手机" : "桌面", "改名、正文、行复用、分组合计、CoT 区间、撤销和搜索更新");
    await page.close();
  }
} finally { await browser.close(); }
