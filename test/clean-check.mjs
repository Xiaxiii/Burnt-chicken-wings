// 清理页总览（可清理预设、清理、最近删除恢复、已归档恢复）和体检导出报告的端到端检查。
// 先构建并在仓库根目录运行 8765 静态服务。用法：node test/clean-check.mjs
import { chromium } from "playwright";
const S = new URL("./shots/", import.meta.url).pathname;
import assert from "node:assert";
const exe = process.env.PW_CHROME || undefined;
const browser = await chromium.launch({ executablePath: exe });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, acceptDownloads: true });
const page = await ctx.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));
const ok = (m) => console.log("✓", m);
// 模拟酒馆服务器：用户文件、预设保存/删除
const files = new Map(), calls = { del: [], save: [], fdel: [] };
await page.route("**/api/files/upload", async (r) => {
  const b = r.request().postDataJSON();
  files.set(`user/files/${b.name}`, Buffer.from(b.data, "base64"));
  r.fulfill({ json: { path: `/user/files/${b.name}` } });
});
await page.route("**/api/files/verify", (r) => r.fulfill({ json: Object.fromEntries(r.request().postDataJSON().urls.map((u) => [u, files.has(u)])) }));
await page.route("**/api/files/delete", (r) => { const p = r.request().postDataJSON().path; calls.fdel.push(p); files.delete(p); r.fulfill({ status: 200, body: "" }); });
await page.route("**/user/files/**", (r) => {
  const k = decodeURIComponent(new URL(r.request().url()).pathname).replace(/^.*?(user\/files\/)/, "$1");
  const b = files.get(k);
  b ? r.fulfill({ body: b, contentType: "application/gzip" }) : r.fulfill({ status: 404 });
});
await page.route("**/api/presets/delete", (r) => { calls.del.push(r.request().postDataJSON()); r.fulfill({ status: 200, body: "" }); });
await page.route("**/api/presets/save", (r) => { const b = r.request().postDataJSON(); calls.save.push(b); r.fulfill({ json: { name: b.name } }); });
await page.goto("http://127.0.0.1:8765/test/site/index.html");
await page.waitForFunction(() => window.__presetAtelier?.open, null, { timeout: 15000 });

// 加几个「可清理」的预设：旧版本、完全相同的两份；方案「旧文风」用着旧版本；
// 再放一份已归档的预设（服务器上的用户文件），方案「归档方案」用着它
await page.evaluate(() => {
  const m = window.__mock;
  const zsx = m.presets[m.names.length - 1];
  const old = structuredClone(zsx);
  old.prompts = old.prompts.slice(0, Math.floor(old.prompts.length * 0.8));
  const twin = { prompts: [{ identifier: "a", name: "甲", content: "双人成行的第一条，内容足够长，可以算指纹。" }, { identifier: "b", name: "乙", content: "双人成行的第二条，内容足够长，可以算指纹。" }], prompt_order: [] };
  m.names.push("【众生相】Claude-Lite-v1.7", "双人成行 V6.0", "双人成行 V6.0(1)", "独立的小预设");
  m.presets.push(old, twin, structuredClone(twin), { prompts: [{ identifier: "z", content: "完全不同的内容，独立存在，不该被标记。" }] });
  // 让预设列表像酒馆一样是同一个对象（删除后能看到变化）
  const c = window.SillyTavern.getContext();
  const base = c.getPresetManager();
  const map = Object.fromEntries(m.names.map((n, i) => [n, i]));
  c.getPresetManager = () => ({ ...base, getPresetList: () => ({ presets: m.presets, preset_names: map }) });
  c.getRequestHeaders = () => ({ "Content-Type": "application/json" });
  c.extensionSettings.presetAtelier = {
    schemes: [
      { id: "s1", name: "旧文风", preset: "【众生相】Claude-Lite-v1.7", scope: "all", states: {}, groupStates: {} },
      { id: "s2", name: "归档方案", preset: "归档甲", scope: "all", states: {}, groupStates: {} }
    ],
    archive: [
      { name: "归档甲", path: "user/files/pa-preset-a.json", gz: false, at: Date.now() - 864e5, size: 120 },
      { name: "归档乙", path: "user/files/pa-preset-b.json", gz: false, at: Date.now() - 864e5, size: 120 }
    ]
  };
  window.__toasts = [];
  window.toastr = Object.fromEntries(["success", "info", "warning", "error"].map((k) => [k, (m) => window.__toasts.push(`${k}:${m}`)]));
});
for (const k of ["a", "b"]) files.set(`user/files/pa-preset-${k}.json`, Buffer.from(JSON.stringify({ prompts: [{ identifier: k, name: k, content: "归档里的预设" }], prompt_order: [] })));
const toasts = () => page.evaluate(() => window.__toasts.splice(0));
const presetNames = () => page.evaluate(() => Object.keys(window.SillyTavern.getContext().getPresetManager().getPresetList().preset_names));
const C = "[data-page=clean]";
await page.evaluate(() => window.__presetAtelier.open("clean"));
await page.waitForSelector(`${C} [data-mc-pick]`);
await page.waitForTimeout(300);

// 可清理项：旧版本 + 完全相同的一份；当前预设、最新版、保留的那份不列；默认全选，方案在用的除外（3.0.9）
const items = await page.$$eval(`${C} [data-mc="clean-list"] .mdl-check-row`, (xs) => xs.map((x) => ({ name: x.querySelector(".mdl-row-name").textContent, sub: x.querySelector(".mdl-row-sub").textContent, on: x.querySelector("input").checked })));
console.log(items.map((x) => `${x.name} | ${x.sub}`).join("\n"));
assert.deepEqual(items.map((x) => x.name).sort(), ["【众生相】Claude-Lite-v1.7", "双人成行 V6.0(1)"].sort());
assert.match(items.find((x) => x.name.startsWith("【众生相】")).sub, /^方案「旧文风」在用 · 有新版「/, "方案用着的预设写明谁在用");
assert.equal(items.find((x) => x.name === "双人成行 V6.0(1)").sub, "与「双人成行 V6.0」完全相同");
assert.deepEqual(items.map((x) => [x.name, x.on]).sort(), [["【众生相】Claude-Lite-v1.7", false], ["双人成行 V6.0(1)", true]].sort(), "默认勾选没人用的，方案在用的不勾");
assert.match(await page.locator(`${C} [data-mc="headline"]`).innerText(), /^发现 2 项可清理内容，预计释放 /);
assert.match(await page.locator(`${C} [data-mc="clean-btn"]`).innerText(), /^清理所选 1 项（/);
await page.screenshot({ path: S + "c-1-suggest.png" });
// 全选连在用的也勾上；再点全不选 → 按钮提示先勾选；点了也不删
await page.click(`${C} [data-mc-act="toggle-all"]`);
assert.match(await page.locator(`${C} [data-mc="clean-btn"]`).innerText(), /^清理所选 2 项（/);
await page.click(`${C} [data-mc-act="toggle-all"]`);
assert.equal(await page.locator(`${C} [data-mc-act="toggle-all"]`).innerText(), "全选");
assert.equal(await page.locator(`${C} [data-mc="clean-btn"]`).innerText(), "请先勾选清理项");
await page.click(`${C} [data-mc-act="clean-sel"]`); await page.waitForTimeout(200);
assert.equal(calls.del.length, 0);
assert.ok((await toasts()).includes("info:请先勾选要清理的项"));
// 只勾重复的那份
await page.locator(`${C} .mdl-check-row`, { hasText: "双人成行 V6.0(1)" }).locator("input").check();
assert.match(await page.locator(`${C} [data-mc="clean-btn"]`).innerText(), /^清理所选 1 项（/);
assert.equal(await page.locator(`${C} [data-mc="clean-note"]`).innerText(), "已清理项将移入「最近删除」，支持随时恢复");
await page.click(`${C} [data-mc-act="clean-sel"]`);
await page.waitForFunction(() => window.__toasts.some((t) => t.startsWith("success:已清理")), null, { timeout: 10000 });
await page.waitForTimeout(400);
assert.deepEqual(calls.del.map((x) => x.name), ["双人成行 V6.0(1)"], "只删了勾选的那份");
assert.ok((await toasts()).includes("success:已清理 1 项，可在「最近删除」找回"));
assert.ok(!(await presetNames()).includes("双人成行 V6.0(1)"));
assert.match(await page.locator(`${C} [data-top="trash"]`).innerText(), /最近删除 1/);
assert.match(await page.locator(`${C} [data-mc="sub"]`).innerText(), /^已清理 1 项，释放 /);
assert.deepEqual(await page.$$eval(`${C} [data-mc="clean-list"] .mdl-row-name`, (xs) => xs.map((x) => x.textContent)), ["【众生相】Claude-Lite-v1.7"], "清理后列表重新扫描");
await page.screenshot({ path: S + "c-2-cleaned.png" });
ok("总览：列出可清理预设，默认勾选没人用的；按勾选清理，进「最近删除」");

// 最近删除：恢复
await page.click(`${C} [data-top="trash"]`); await page.waitForTimeout(300);
const trow = page.locator(`${C} .pa-trash-row`, { hasText: "双人成行 V6.0(1)" });
assert.match(await trow.innerText(), /预设/);
await trow.locator('[data-x="trashrestore"]').click();
await page.waitForTimeout(800);
assert.equal(calls.save.at(-1)?.name, "双人成行 V6.0(1)", "恢复时重新保存预设");
assert.deepEqual(calls.save.at(-1).preset.prompts.map((x) => x.identifier), ["a", "b"], "恢复的是完整预设");
assert.match(await page.locator(`${C} [data-top="trash"]`).innerText(), /^最近删除$/);
assert.equal(await page.locator(`${C} .pa-trash-row`).count(), 0);
ok("最近删除：一键恢复预设");

// 已归档：「全部预设」展开后有「查看已归档（2）」；套用方案时自动从归档恢复
await page.click(`${C} [data-top="overview"]`); await page.waitForTimeout(300);
assert.deepEqual(await page.$$eval(`${C} [data-mc="clean-list"] .mdl-row-name`, (xs) => xs.map((x) => x.textContent).sort()), ["【众生相】Claude-Lite-v1.7", "双人成行 V6.0(1)"].sort(), "恢复后回到总览重新扫描");
await page.click(`${C} [data-mc="det-presets"] > summary .mdl-row-name`); await page.waitForTimeout(300);
assert.equal(await page.locator(`${C} .mdl-preset-row`).count(), (await presetNames()).length, "全部预设列出来");
assert.equal(await page.locator(`${C} .mdl-preset-row .mdl-tag-cur`).count(), 1, "标出当前使用");
assert.equal(await page.locator(`${C} [data-mc-act="view-arch"]`).innerText(), "查看已归档（2）");
await page.evaluate(() => window.__presetAtelier.open("schemes"));
await page.waitForTimeout(300);
const card = page.locator(".pa-srow", { hasText: "归档方案" });
assert.match(await card.innerText(), /已归档/);
const nSave = calls.save.length;
await card.locator('[data-a="apply"]').click();
await page.waitForTimeout(1200);
assert.equal(calls.save.length, nSave + 1, "套用方案时恢复了归档");
assert.equal(calls.save.at(-1).name, "归档甲");
assert.ok(!files.has("user/files/pa-preset-a.json"), "恢复后归档文件删除");
assert.ok((await presetNames()).includes("归档甲"));
// 在清理页的归档窗口里恢复另一份
await page.evaluate(() => window.__presetAtelier.open("clean"));
await page.waitForTimeout(400);
if (!(await page.locator(`${C} [data-mc="det-presets"]`).evaluate((d) => d.open))) await page.click(`${C} [data-mc="det-presets"] > summary .mdl-row-name`);
await page.waitForTimeout(200);
await page.click(`${C} [data-mc-act="view-arch"]`);
const arch = page.locator(".pa-sheet-mask:not(.pa-out) .mdl-arch-sheet");
await arch.waitFor();
assert.equal(await arch.locator('[data-arch="restore"]').count(), 1);
assert.match(await arch.innerText(), /归档乙/);
await arch.locator('[data-arch="restore"]').click();
await page.waitForTimeout(800);
assert.equal(calls.save.at(-1).name, "归档乙");
assert.equal(files.size, 0);
assert.match(await arch.innerText(), /暂无已归档预设/);
await page.click(".pa-sheet-mask:not(.pa-out) .pa-sheet-actions .pa-btn-primary"); await page.waitForTimeout(300);
ok("已归档：套用方案时自动恢复；归档窗口里可直接恢复");

// 体检 → 导出报告（脱敏）：模拟用户那次打开的请求记录
await page.evaluate(() => {
  const E = (name, start, dur, size, rs, extra) => ({ name: location.origin + name, startTime: start, duration: dur, requestStart: start + 20, transferSize: size, encodedBodySize: size, decodedBodySize: size * 4, responseStart: rs ?? start + 500, responseEnd: start + dur, initiatorType: "fetch", workerStart: 0, ...extra });
  const list = [
    E("/api/plugins/baibaoku/v1/settings/fast-get", 1200, 34600, 11.2 * 1048576, 3000),
    E("/api/characters/all", 2500, 20500, 2.7 * 1048576, 4000),
    E("/api/characters/get", 9000, 7000, 200000, 15000),
    ...Array.from({ length: 8 }, (_, i) => E(`/thumbnail?type=avatar&file=秘密角色${i}.png`, 30000, 25600 - i * 100, 300, 55000)),
    { name: "https://cdn.example.net/lib.js", startTime: 800, duration: 2400, requestStart: 0, responseStart: 0, responseEnd: 3200, transferSize: 0, encodedBodySize: 0, decodedBodySize: 0, initiatorType: "script", workerStart: 0 }
  ];
  const orig = performance.getEntriesByType.bind(performance);
  performance.getEntriesByType = (t) => t === "resource" ? list : orig(t);
  globalThis.__paTiming.readyAt = 85100;
  window.__presetAtelier.open("health");
});
await page.waitForFunction(() => { const h = document.querySelector('[data-page=health] [data-mh="headline"]'); return h && !/正在检查/.test(h.textContent); }, null, { timeout: 15000 });
const rd = page.waitForEvent("download");
await page.click('[data-page=health] [data-h="export"]');
const rep = JSON.parse(await (await import("node:fs")).promises.readFile(await (await rd).path(), "utf8"));
assert.equal(rep.format, "burnt-chicken-wings-diagnostics/1");
assert.equal(rep.timing.chatInteractive, null);
assert.ok(rep.categories.some((c) => c.cat === "settings" && c.providers["柏宝库"] === 1), JSON.stringify(rep.categories.map((c) => [c.cat, c.providers])));
assert.ok(rep.requests.some((r) => r.path === "外部：cdn.example.net"));
assert.ok(!JSON.stringify(rep).includes("秘密角色"), "报告不含角色文件名");
ok("体检：导出报告，路径脱敏");

// 玫瑰芋泥
await page.evaluate(() => window.__presetAtelier.open("look")); await page.waitForTimeout(300);
await page.click('[data-theme-id="taro"]');
await page.waitForTimeout(200);
await page.screenshot({ path: S + "c-7-taro.png" });
await page.evaluate(() => window.__presetAtelier.open("clean")); await page.waitForTimeout(400);
await page.screenshot({ path: S + "c-8-taro-clean.png" });
await page.evaluate(() => window.__presetAtelier.open("organize"));
await page.waitForTimeout(300);
await page.screenshot({ path: S + "c-9-taro-organize.png" });
assert.deepEqual(errs, []);
console.log("清理与体检检查全部通过");
await browser.close();
