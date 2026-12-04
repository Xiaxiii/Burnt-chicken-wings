// 3.0.7 编辑方案顶部常驻单行「用现在的状态覆盖」：副标题写有几处不同；点「用现在的覆盖」另开确认窗，
// 条目开关总是更新，人设方案记了才默认勾，API 默认不勾；确认后保存并关窗。「条目开关的范围」默认折叠
import { chromium } from "playwright";
import assert from "node:assert";
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));
await page.goto("http://127.0.0.1:8765/test/site/index.html");
await page.waitForFunction(() => window.__presetAtelier?.open, null, { timeout: 15000 });
await page.evaluate(() => {
  const c = window.SillyTavern.getContext();
  c.characters = [{ name: "沈砚", avatar: "shen.png" }]; c.characterId = "0";
  const m = window.__mock, live = m.live;
  const order = (live.prompt_order?.find((x) => x.character_id === 100001) || live.prompt_order?.[0])?.order || [];
  const states = {}; order.forEach((o, i) => { states[o.identifier] = i < 3 ? o.enabled === false : o.enabled !== false; });
  const conn = { siteId: "v", model: "gemini-4-argon", source: "custom", url: "https://v.example/v1" };
  c.extensionSettings.presetAtelier = {
    sites: [{ id: "v", name: "vertex逆", source: "custom", url: "https://v.example/v1", model: "gemini-4-argon", models: ["gemini-4-argon"] }],
    schemes: [
      { id: "a", name: "全不同", preset: m.names[m.names.length - 1], scope: "all", states, groupStates: {}, charKey: "shen.png", persona: "old.png", personaName: "旧人设", conn, siteId: "v" },
      { id: "b", name: "留着API", preset: m.names[m.names.length - 1], scope: "all", states: { ...states }, groupStates: {}, charKey: "shen.png", conn, siteId: "v" },
      { id: "c", name: "没记", preset: m.names[m.names.length - 1], scope: "all", states: {}, groupStates: {}, charKey: "shen.png" }
    ]
  };
  window.__presetAtelier.open("more", "schemes");
});
await page.waitForTimeout(600);
const top = ".pa-sheet-mask:not(.pa-out)";
const last = `${top} >> nth=-1`;
const S = (id) => page.evaluate((id) => window.SillyTavern.getContext().extensionSettings.presetAtelier.schemes.find((x) => x.id === id), id);
const open = async (n) => { await page.locator(".pa-srow", { hasText: n }).locator("[data-a=edit]").click(); await page.waitForTimeout(500); };
const card = () => page.locator(`${top} .pa-sync`);
const confirm = () => page.locator(last).locator(".pa-sync-sheet");

// 1) 全不同：副标题写几处不同；确认窗列出人设、API 新旧；人设默认勾、API 默认不勾
await open("全不同");
assert.match(await card().innerText(), /条目开关 3 处不同 · 人设、API不同/);
assert.ok(await card().evaluate((x) => x.classList.contains("is-diff")));
const box = await card().boundingBox(), name = await page.locator(`${top} [data-f=name]`).boundingBox();
assert.ok(box.y < name.y, "在表单最上面");
assert.equal(await page.locator(`${top} .pa-scope-fold`).evaluate((x) => x.open), false, "范围默认折叠");
assert.match(await page.locator(`${top} .pa-save-scope`).innerText(), /全部条目/);
await page.click(`${top} [data-f=sync]`); await page.waitForTimeout(400);
const ct = await confirm().innerText();
assert.match(ct, /条目开关（全部条目）[\s\S]*有 3 处不同/);
assert.match(ct, /旧人设[\s\S]*→ 我/);
assert.match(ct, /vertex逆[\s\S]*→ example\.com · claude-x/);
assert.equal(await confirm().locator("[data-sync=persona]").isChecked(), true, "记了人设默认勾");
assert.equal(await confirm().locator("[data-sync=api]").isChecked(), false, "API 默认不勾");
// 取消：编辑窗还在，什么都没改
await page.locator(last).locator(".pa-sheet-actions .pa-btn", { hasText: "取消" }).click(); await page.waitForTimeout(400);
assert.equal(await page.locator(top).count(), 1, "取消确认后编辑窗还在");
assert.equal((await S("a")).persona, "old.png");
// 勾上 API 后覆盖：保存并关窗
await page.click(`${top} [data-f=sync]`); await page.waitForTimeout(400);
await confirm().locator("[data-sync=api]").check();
await page.locator(last).locator(".pa-sheet-actions .pa-btn-primary").click(); await page.waitForTimeout(600);
assert.equal(await page.locator(top).count(), 0, "覆盖后关窗");
let s = await S("a");
assert.equal(s.persona, "u.png");
assert.equal(s.conn.url, "https://example.com/v1");
// 一样时卡片仍在，副标题换成说明
await open("全不同");
assert.match(await card().innerText(), /更新现在的条目开关，人设和 API 可选/, "和现在一样时仍显示");
assert.ok(!(await card().evaluate((x) => x.classList.contains("is-diff"))));
await page.keyboard.press("Escape"); await page.waitForTimeout(400);

// 2) 只覆盖条目开关：API 不勾，不动
await open("留着API");
await page.click(`${top} [data-f=sync]`); await page.waitForTimeout(400);
await page.locator(last).locator(".pa-sheet-actions .pa-btn-primary").click(); await page.waitForTimeout(600);
s = await S("b");
assert.equal(s.conn.url, "https://v.example/v1", "没勾的 API 不动");
await open("留着API");
assert.doesNotMatch(await card().innerText(), /条目开关/, "条目开关已更新");
await page.keyboard.press("Escape"); await page.waitForTimeout(400);

// 3) 方案没记人设和 API：卡片仍在；确认窗里人设默认不勾，勾上后补记进去
await open("没记");
assert.match(await card().innerText(), /更新现在的条目开关/);
await page.click(`${top} [data-f=sync]`); await page.waitForTimeout(400);
assert.match(await confirm().innerText(), /未记录[\s\S]*→ 我/);
assert.equal(await confirm().locator("[data-sync=persona]").isChecked(), false, "没记人设默认不勾");
await confirm().locator("[data-sync=persona]").check();
await page.locator(last).locator(".pa-sheet-actions .pa-btn-primary").click(); await page.waitForTimeout(600);
assert.equal((await S("c")).persona, "u.png", "补记当前人设");

// 4) 范围：展开后选「只保存勾选的分组」才显示分组列表，摘要跟着变
await open("没记");
await page.locator(`${top} .pa-scope-fold > summary`).click(); await page.waitForTimeout(250);
assert.ok(await page.locator(`${top} .pa-groups-pick`).isHidden(), "选全部条目时不显示分组");
const grp = page.locator(`${top} input[name=pa-scope3][value=groups]`);
if (await grp.isEnabled()) {
  await grp.check(); await page.waitForTimeout(150);
  assert.ok(await page.locator(`${top} .pa-groups-pick`).isVisible());
  assert.match(await page.locator(`${top} .pa-save-scope`).innerText(), /个分组|未选分组/);
}
await page.keyboard.press("Escape"); await page.waitForTimeout(300);
assert.deepStrictEqual(errs, [], "没有页面错误");
await browser.close();
console.log("scheme-sync-check ok");
