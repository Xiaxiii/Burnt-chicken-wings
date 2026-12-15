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
const S = (id) => page.evaluate((id) => window.SillyTavern.getContext().extensionSettings.presetAtelier.schemes.find((x) => x.id === id), id);
const open = async (n) => { await page.locator(".pa-srow", { hasText: n }).locator("[data-a=edit]").click(); await page.waitForTimeout(500); };

const card = () => page.locator(`${top} .pa-sl-refresh`);
const fold = (part) => page.locator(`${top} [data-part="${part}"]`);
const refresh = async () => {
  await card().getByRole("button", { name: "用现在的覆盖" }).click();
  await page.locator(top).waitFor({ state: "hidden" });
};

// 覆盖入口在表单顶部，各项默认收起。取消编辑时不写入。
await open("全不同");
assert.ok((await card().boundingBox()).y < (await page.locator(`${top} [data-f=name]`).boundingBox()).y);
assert.equal(await fold("prompts").evaluate(x => x.open), false);
assert.match(await fold("prompts").locator("summary").innerText(), /全部条目/);
await page.keyboard.press("Escape");
await page.locator(top).waitFor({ state: "hidden" });
assert.equal((await S("a")).persona, "old.png");

// 覆盖会应用表单选择，原有的人设和 API 仍可按方案保留。
await open("全不同");
await fold("persona").locator("summary").click();
await fold("persona").locator("[data-f=persona]").selectOption("u.png");
await fold("api").locator("summary").click();
await fold("api").locator("[data-f=api]").selectOption("__live");
await refresh();
let s = await S("a");
assert.equal(s.persona, "u.png");
assert.equal(s.conn.url, "https://example.com/v1");

const previous = await S("b");
await open("留着API");
await refresh();
s = await S("b");
assert.equal(s.conn.url, previous.conn.url, "保留表单中选定的站点");
assert.deepEqual(s.states, (await S("a")).states, "两次覆盖均保存当前条目开关");

await open("没记");
assert.match(await fold("persona").locator("summary").innerText(), /不记录/);
await fold("prompts").locator("summary").click();
assert.ok(await fold("prompts").locator(".pa-groups-pick").isHidden());
const groupMode = fold("prompts").locator('[name=pa-scope][value=groups]');
if (await groupMode.isEnabled()) {
  await groupMode.check();
  assert.ok(await fold("prompts").locator(".pa-groups-pick").isVisible());
  assert.match(await fold("prompts").locator("summary").innerText(), /个分组|未选分组/);
  await fold("prompts").locator('[name=pa-scope][value=all]').check();
}
await fold("persona").locator("summary").click();
await fold("persona").locator("[data-f=persona]").selectOption("u.png");
await refresh();
assert.equal((await S("c")).persona, "u.png", "补记当前人设");
assert.deepStrictEqual(errs, []);
await browser.close();
console.log("scheme-sync-check ok");
