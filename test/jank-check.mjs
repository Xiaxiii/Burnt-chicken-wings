// 2.7.8 运行中的卡顿记录：别的代码卡住页面时记为卡顿且不算在本扩展头上；本扩展处理计时；体检页显示结论
// 3.0.0 体检页改版：卡顿条形图下一行写「卡顿 N 次 · 最长」和是不是本扩展引起；「自身耗时」展开列出各项处理；页脚「清空卡顿记录」
// 用法：在仓库根目录 bash test/run-browser.sh test/jank-check.mjs
import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));
await page.goto(`http://127.0.0.1:${process.env.PA_PORT || 8765}/test/site/index.html`);
await page.waitForFunction(() => window.__presetAtelier?.open);
// 模拟的第三方扩展「Fake-Heavy」占住页面 300 毫秒
await page.addScriptTag({ url: "/test/site/scripts/extensions/third-party/Fake-Heavy/heavy.js" });
await page.evaluate(() => window.__fakeHeavy(300));
await page.waitForTimeout(300);
// 本扩展处理：切换聊天、切换预设事件，翻几页
await page.evaluate(async () => { const c = window.SillyTavern.getContext(); await c.eventSource.emit(c.eventTypes.CHAT_CHANGED); await c.eventSource.emit(c.eventTypes.PRESET_CHANGED, { apiId: "openai" }); });
await page.evaluate(() => window.__presetAtelier.open("organize"));
await page.evaluate(() => window.__presetAtelier.open("conn"));
await page.evaluate(() => window.__presetAtelier.open("health"));
const H = "[data-page=health]";
await page.waitForFunction((H) => !/正在检查/.test(document.querySelector(`${H} [data-mh="headline"]`)?.textContent || "正在检查"), H, { timeout: 15000 });
const j = await page.evaluate(() => window.__presetAtelier.jank());
const mode = j.mode;
if (mode !== "none") {
  assert.ok(j.count >= 1, "记下了卡顿");
  const big = j.stalls.find((s) => s.ms >= 250);
  assert.ok(big, "300 毫秒那次记下了");
  assert.ok(!big.byMdl && !big.own.length, "别的代码造成的卡顿不算在本扩展头上");
  if (mode === "loaf") {
    assert.ok(j.scripts.some((s) => /Fake-Heavy/.test(s.who)), "卡顿帧里的脚本归到扩展「Fake-Heavy」：" + JSON.stringify(j.scripts.slice(0, 3)));
    console.log("✓ 卡顿归到具体扩展：Fake-Heavy");
  }
  // 条形图默认选中有卡顿的一段
  const main = await page.locator(`${H} [data-mh="detail-main"]`).innerText();
  const sub = await page.locator(`${H} [data-mh="detail-sub"]`).innerText();
  assert.match(main, /卡顿 \d+ 次，最长 /, main);
  assert.match(sub, /^(非焦香鸡翅引起|焦香鸡翅同期有活动，非主因)$/, "不算在本扩展头上：" + sub);
}
// 自身耗时：展开列出本扩展各项处理
await page.locator(`${H} [data-mh="det-own"] > summary`).click();
await page.waitForTimeout(400); // <details> 展开有动效
const own = await page.locator(`${H} [data-mh="body-own"]`).innerText();
assert.match(own, /事件：切换聊天/);
assert.match(own, /显示页面：预设/);
console.log("✓ 别的代码造成的卡顿被记录，不算在本扩展头上；本扩展各项处理有计时");
// 清空：确认后重新统计
await page.click(`${H} [data-h=clear]`);
await page.locator(".pa-sheet-mask:not(.pa-out) .pa-sheet-actions .pa-btn-primary, .pa-sheet-mask:not(.pa-out) .pa-sheet-actions .pa-btn-danger").last().click();
await page.waitForTimeout(400);
const j2 = await page.evaluate(() => window.__presetAtelier.jank());
assert.ok(j2.stalls.every((s) => s.ms < 250), "清空后没有之前那次卡顿");
assert.doesNotMatch(await page.locator(`${H} [data-mh="detail-main"]`).innerText(), /最长 3\d\d/);
console.log("✓ 清空记录后重新统计");
assert.deepEqual(errs, []);
await browser.close();
