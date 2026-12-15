// 清理页「其他检查」（扩展数据、角色卡、世界书）、本地备份 + 日落海岸配色。
// 3.0.0 起这些在「总览 → 其他检查」各自的窗口里，删除改为长按。
// 先构建并在仓库根目录运行 8765 静态服务。用法：node test/cleanmore-check.mjs
import { chromium } from "playwright";
import assert from "node:assert";
import { hold } from "./hold.mjs";
const S = new URL("./shots/", import.meta.url).pathname;
const exe = process.env.PW_CHROME || undefined;
const browser = await chromium.launch({ executablePath: exe });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, acceptDownloads: true });
const page = await ctx.newPage();
const errs = [];
const ok = (m) => console.log("✓", m);
page.on("pageerror", (e) => errs.push(e.message));
const deleted = [];
await page.route("**/api/extensions/discover", (r) => r.fulfill({ json: [{ type: "system", name: "regex" }, { type: "local", name: "third-party/st-goodext" }, { type: "local", name: "third-party/Burnt-chicken-wings" }] }));
await page.route("**/scripts/extensions/third-party/st-goodext/manifest.json", (r) => r.fulfill({ json: { display_name: "好扩展", js: "index.js" } }));
await page.route("**/scripts/extensions/third-party/st-goodext/index.js", (r) => r.fulfill({ contentType: "text/javascript", body: 'import { x } from "./src/core.js"; export const a = 1;' }));
await page.route("**/scripts/extensions/third-party/st-goodext/src/core.js", (r) => r.fulfill({ contentType: "text/javascript", body: 'extension_settings["myHiddenKey"] = {}; extension_settings.anotherKey = 1;' }));
await page.route("**/scripts/extensions/regex/manifest.json", (r) => r.fulfill({ json: { display_name: "Regex", js: "index.js" } }));
await page.route("**/scripts/extensions/regex/index.js", (r) => r.fulfill({ contentType: "text/javascript", body: "extension_settings.regex = [];" }));
await page.route("**/scripts/extensions/third-party/Burnt-chicken-wings/manifest.json", (r) => r.fulfill({ json: { display_name: "焦香鸡翅", js: "index.js" } }));
await page.route("**/scripts/extensions/third-party/Burnt-chicken-wings/index.js", (r) => r.fulfill({ contentType: "text/javascript", body: 'var KEY = "presetAtelier";' }));
const charGets = [];
await page.route("**/api/characters/get", (r) => {
  const a = r.request().postDataJSON().avatar_url;
  charGets.push(a);
  const base = { name: "姜泰温", avatar: a, data: { description: "高中生", personality: "冷", scenario: "", first_mes: "你好", mes_example: "", tags: [] } };
  if (a === "jiang1.png") { base.data.description = "大学生"; base.data.first_mes = "嗨"; }
  r.fulfill({ json: base });
});
await page.route("**/api/characters/delete", (r) => { deleted.push(r.request().postDataJSON()); r.fulfill({ status: 200, body: "" }); });
await page.goto("http://127.0.0.1:8765/test/site/index.html");
await page.waitForFunction(() => window.__presetAtelier?.open, null, { timeout: 15000 });
await page.evaluate(() => {
  const c = window.SillyTavern.getContext();
  c.getRequestHeaders = () => ({ "Content-Type": "application/json" });
  Object.assign(c.extensionSettings, { regex: [1, 2, 3], myHiddenKey: { a: "x".repeat(5000) }, anotherKey: 1, oldUninstalled: { big: "y".repeat(40000) }, goodext: { v: 1 }, disabledExtensions: [] });
  c.characters = [
    { name: "姜泰温", avatar: "jiang.png", shallow: true, data_size: 5000, date_last_chat: Date.now() - 864e5, chat_size: 120000 },
    { name: "姜泰温", avatar: "jiang1.png", shallow: true, data_size: 5000, date_last_chat: 0 },
    { name: "Julian", avatar: "julian.png", shallow: true, data_size: 3000 }
  ];
  c.characterId = 0;
  c.getCharacters = async () => { c.characters = c.characters.filter((x) => !window.__delChars?.includes(x.avatar)); };
  window.__toasts = [];
  window.toastr = Object.fromEntries(["success", "info", "warning", "error"].map((k) => [k, (m) => window.__toasts.push(`${k}:${m}`)]));
  window.__presetAtelier.open("clean");
});
await page.waitForTimeout(400);
const top = ".pa-sheet-mask:not(.pa-out)";
const kind = () => page.$eval(`${top} .mdl-kind-sheet`, (x) => x.innerText);
const closeSheet = async () => { await page.click(`${top} .pa-sheet-actions .pa-btn-primary`); await page.waitForTimeout(350); };
const row = (name) => page.locator("[data-page=clean] .mdl-row", { has: page.locator(".mdl-row-name", { hasText: new RegExp(`^${name}$`) }) });
const toasts = () => page.evaluate(() => window.__toasts.splice(0));

// ---------- 扩展数据：总览 → 其他检查 → 扩展数据「检查」
assert.match(await row("扩展数据").innerText(), /\d+ 项/);
await row("扩展数据").locator('[data-mc-act="view-ext"]').click();
await page.waitForSelector(`${top} .mdl-kind-sheet`); await page.waitForTimeout(600);
let txt = await kind();
assert.match(txt, /oldUninstalled[\s\S]*可能已卸载/);
assert.match(txt, /regex[\s\S]*酒馆内置/);
assert.match(txt, /goodext[\s\S]*推测属于：好扩展/);
assert.match(txt, /myHiddenKey[\s\S]*可能已卸载/);
await page.click(`${top} [data-x="scan"]`);
await page.waitForFunction(() => [...document.querySelectorAll(".mdl-kind-sheet")].pop()?.innerText.includes("重新检测"), null, { timeout: 10000 });
txt = await kind();
assert.match(txt, /myHiddenKey[\s\S]*检测：好扩展在用/, "跟进相对 import 后找到使用者");
assert.match(txt, /oldUninstalled[\s\S]*检测：已安装扩展的代码里没找到它，疑似卸载残留，删除前请核对/);
assert.match(txt, /勾选 1 项疑似残留/);
assert.match(txt, /goodext[\s\S]*名称像「好扩展」，请确认/);
assert.ok(await page.$eval(`${top} input[data-k="presetAtelier"]`, (x) => x.disabled), "本扩展的数据不能勾");
await page.screenshot({ path: S + "m-1-ext.png" });
await page.click(`${top} [data-x="pickorphans"]`); await page.waitForTimeout(200);
assert.ok(await page.$eval(`${top} input[data-k="oldUninstalled"]`, (x) => x.checked), "疑似残留被勾选");
// 只点一下不删，提示长按；按住才删，删掉的进「最近删除」
await toasts();
await page.click(`${top} [data-x="del"]`); await page.waitForTimeout(300);
assert.ok(await page.evaluate(() => "oldUninstalled" in window.SillyTavern.getContext().extensionSettings), "只点一下不删");
assert.ok((await toasts()).some((t) => /长按/.test(t)), "只点一下提示长按");
await hold(page, `${top} [data-x="del"]`);
assert.ok(!(await page.evaluate(() => "oldUninstalled" in window.SillyTavern.getContext().extensionSettings)), "按住后删除");
assert.ok((await toasts()).includes("success:已删除 1 项扩展数据，可在「最近删除」恢复"));
await closeSheet();
assert.match(await page.locator('[data-page=clean] [data-top="trash"]').innerText(), /最近删除 1/);
ok("扩展数据：从总览打开，检测、勾选残留、长按删除");

// ---------- 角色卡：有同名时总览显示「1 组同名」和「查看」
await page.click('[data-page=clean] [data-mc-act="rescan"]'); await page.waitForTimeout(300);
assert.match(await row("角色卡").innerText(), /3 张[\s\S]*1 组同名/);
await row("角色卡").locator('[data-mc-act="view-char"]').click();
await page.waitForSelector(`${top} .mdl-kind-sheet`);
assert.match(await kind(), /同名 1 组/);
await page.waitForFunction(() => [...document.querySelectorAll(".mdl-kind-sheet")].pop()?.innerText.includes("不同之处"), null, { timeout: 5000 });
assert.match(await kind(), /不同之处：描述、开场白/, "按需加载的角色卡向服务器读取完整内容后逐项比较");
assert.deepEqual(charGets.sort(), ["jiang.png", "jiang1.png"]);
assert.ok(await page.$eval(`${top} input[data-k="jiang.png"]`, (x) => x.disabled), "正在聊天的不能勾选");
await page.screenshot({ path: S + "m-2-char.png" });
// 忽略：这一组不再提示；「重新检测」后重新出现
await page.click(`${top} [data-x="ignore"]`); await page.waitForTimeout(150);
assert.match(await kind(), /同名的都已忽略/); assert.ok(!(await page.$(`${top} input[data-k="jiang1.png"]`)), "忽略后不再列出");
await page.click(`${top} [data-x="recheck"]`); await page.waitForTimeout(250);
assert.match(await kind(), /同名 1 组/, "重新检测后再次提示");
await page.waitForTimeout(300);
assert.equal(charGets.length, 4, "重新检测会重新读取内容");
await page.click(`${top} input[data-k="jiang1.png"]`); await page.waitForTimeout(100);
await page.evaluate(() => { window.__delChars = ["jiang1.png"]; });
await page.click(`${top} [data-x="del"]`); await page.waitForTimeout(300);
assert.deepEqual(deleted, [], "角色卡只点一下不删");
await hold(page, `${top} [data-x="del"]`, true);
assert.deepEqual(deleted, [{ avatar_url: "jiang1.png", delete_chats: false }]);
assert.match(await kind(), /没有同名/);
await closeSheet();
assert.match(await row("角色卡").innerText(), /无同名角色/);
ok("角色卡：同名比较、忽略与重新检测、长按删除（保留聊天）");

// ---------- 世界书：复制一本相同的、加一本空的
// 已删除角色卡留下的：「X's Lorebook」X 不在；带 originalData 且对不上；已删角色的附加世界书。现有角色的不算
await page.evaluate(() => {
  const s = globalThis.__wiStore, e = { 1: { uid: 1, comment: "c", content: "设定", key: ["k"] } };
  s["Alice's Lorebook"] = { entries: structuredClone(e) };
  s["Julian's Lorebook"] = { entries: { 1: { uid: 1, comment: "jl", content: "Julian", key: ["jl"] } } };
  s["旧卡世界书"] = { entries: { 1: { uid: 1, comment: "o", content: "旧卡", key: ["o"] } }, originalData: { name: "旧卡世界书", entries: [] } };
  s["姜泰温世界书"] = { entries: { 1: { uid: 1, comment: "j", content: "姜", key: ["j"] } }, originalData: { name: "姜泰温", entries: [] } };
  s["附加残留"] = { entries: { 1: { uid: 1, comment: "a", content: "附加", key: ["a"] } } };
  s["附加在用"] = { entries: { 1: { uid: 1, comment: "b", content: "附加2", key: ["b"] } } };
});
await page.evaluate(async () => {
  const m = await import("/test/site/scripts/world-info.js");
  m.world_info.charLore = [{ name: "gone", extraBooks: ["附加残留"] }, { name: "julian", extraBooks: ["附加在用"] }];
});
await page.evaluate(() => { const s = globalThis.__wiStore; s["示例世界书-副本"] = structuredClone(s["示例世界书"]); s["空的"] = { entries: {} }; });
await page.evaluate(async () => { const m = await import("/test/site/scripts/world-info.js"); m.world_names.push("示例世界书-副本", "空的", "Alice's Lorebook", "Julian's Lorebook", "旧卡世界书", "姜泰温世界书", "附加残留", "附加在用"); });
await page.click('[data-page=clean] [data-mc-act="rescan"]'); await page.waitForTimeout(300);
// 总览里的「检查」只查重复和空书，有问题时换成「查看」
await page.evaluate(async () => {
  const wi = await import("/test/site/scripts/world-info.js");
  const book = "Rose's Lorebook";
  wi.world_names.push(book);
  globalThis.__wiStore[book] = { entries: { 1: { uid: 1, comment: "Rose", content: "玫瑰", key: ["Rose"] } } };
  window.SillyTavern.getContext().extensionSettings.presetAtelier.schemes.push({ id: "keep", name: "保留", preset: window.__mock.names[0], world: { char: { extra: [book] } } });
});
await row("世界书").locator('[data-mc-act="check-world"]').click();
await page.waitForFunction(() => document.querySelector('[data-page=clean] [data-mc="world-btn"]')?.textContent === "查看", null, { timeout: 10000 });
assert.match(await row("世界书").innerText(), /1 本重复、\d 本空书/);
await row("世界书").locator('[data-mc-act="view-world"]').click();
await page.waitForSelector(`${top} .mdl-kind-sheet`);
await page.click(`${top} [data-x="scan"]`);
await page.waitForFunction(() => [...document.querySelectorAll(".mdl-kind-sheet")].pop()?.innerText.includes("重新检查"), null, { timeout: 10000 });
txt = await kind();
assert.match(txt, /条目完全相同（1 组）/); assert.match(txt, /全局启用/); assert.match(txt, /没有条目的世界书（\d）/);
assert.match(txt, /已删除角色卡留下的（3）/);
assert.match(txt, /方案「保留」/);
assert.equal(await page.locator(`${top} input[data-k="Rose's Lorebook"]`).isChecked(), false);
const leftNames = await page.$$eval(`${top} .pa-ck-left input[data-k]`, (xs) => xs.map((x) => x.dataset.k).sort());
assert.deepEqual(leftNames, ["Alice's Lorebook", "旧卡世界书", "附加残留"].sort(), "现有角色的、附加在现有角色上的不算");
assert.match(await page.$eval(`${top} .pa-ck-left`, (x) => x.innerText), /原角色「Alice」/);
await page.click(`${top} [data-x="pickleft"]`); await page.waitForTimeout(100);
assert.equal(await page.$$eval(`${top} .pa-ck-left input:checked`, (xs) => xs.length), 3, "一键勾选残留");
assert.equal(await page.$(`${top} [data-x="pickleft"]`), null, "都勾上后按钮消失");
for (const k of leftNames) await page.click(`${top} .pa-ck-left input[data-k="${k}"]`);
await page.waitForTimeout(100);
await page.screenshot({ path: S + "m-3-world.png" });
const wbHas = (n) => page.evaluate(async (n) => (await import("/test/site/scripts/world-info.js")).world_names.includes(n), n);
await page.click(`${top} input[data-k="示例世界书-副本"]`); await page.waitForTimeout(100);
await page.click(`${top} [data-x="del"]`); await page.waitForTimeout(300);
assert.ok(await wbHas("示例世界书-副本"), "只点一下不删");
await hold(page, `${top} [data-x="del"]`);
assert.ok(!(await wbHas("示例世界书-副本")), "按住后删除");
assert.match(await page.locator('[data-page=clean] [data-top="trash"]').innerText(), /最近删除 2/, "删掉的书进「最近删除」");
// 2.6.3 酒馆的 deleteWorldInfo 返回 false（它的名单里没有这本书）：改用接口删；本来就不在了也算删掉；失败的合成一条提示
await page.evaluate(async () => {
  window.__toasts = [];
  const m = await import("/test/site/scripts/world-info.js");
  for (const n of ["Alice's Lorebook", "附加残留"]) m.world_names.splice(m.world_names.indexOf(n), 1);
});
let delCalls = 0;
await page.route("**/api/worldinfo/delete", (r) => { delCalls++; const n = JSON.parse(r.request().postData()).name; r.fulfill(n === "附加残留" ? { status: 500, body: `World info file ${n}.json doesn't exist.` } : { status: 200, body: "ok" }); });
await page.click(`${top} input[data-k="Alice's Lorebook"]`); await page.waitForTimeout(100);
await page.click(`${top} input[data-k="附加残留"]`); await page.waitForTimeout(100);
await hold(page, `${top} [data-x="del"]`);
const wbToasts = await toasts();
assert.equal(delCalls, 2, "两本都改用接口删");
assert.ok(!wbToasts.some((t) => t.startsWith("error:")), wbToasts.join("|"));
assert.ok(wbToasts.includes("success:已删除 2 本世界书，可在「最近删除」恢复"), wbToasts.join("|"));
await page.unroute("**/api/worldinfo/delete");
await closeSheet();
ok("世界书：总览检查 → 查看；重复、空书、角色残留；长按删除；接口兜底");

// ---------- 本地备份
await page.evaluate(async () => { for (let i = 0; i < 5; i++) await new Promise((res, rej) => { const rq = indexedDB.open("preset-atelier", 3); rq.onupgradeneeded = () => { const d = rq.result; if (!d.objectStoreNames.contains("backups")) d.createObjectStore("backups", { keyPath: "id", autoIncrement: true }).createIndex("preset", "preset"); if (!d.objectStoreNames.contains("assets")) d.createObjectStore("assets"); if (!d.objectStoreNames.contains("trash")) d.createObjectStore("trash", { keyPath: "id" }); }; rq.onerror = () => rej(rq.error); rq.onsuccess = () => { const t = rq.result.transaction("backups", "readwrite"); t.objectStore("backups").add({ preset: "P1", reason: "x", time: i, data: { prompts: ["z".repeat(1000)] } }); t.oncomplete = () => { rq.result.close(); res(); }; t.onerror = () => rej(t.error); }; }); });
await page.click('[data-page=clean] [data-top="local"]'); await page.waitForTimeout(600);
const local = () => page.$eval("[data-page=clean] .mdl-clean-sub", (x) => x.innerText);
assert.match(await local(), /本地备份\s*5 份 · /);
await page.screenshot({ path: S + "m-4-local.png" });
// 2.4.2：保留份数、精简、自动备份开关
assert.ok(await page.$eval('[data-page=clean] [data-x="trim"]', (x) => x.disabled), "没超出默认 10 份时不能精简");
assert.equal(await page.locator('[data-bk="dec"]').count(), 0, "自动备份设置默认折起");
await page.click('.pa-bk-head b'); await page.waitForTimeout(300);
for (let i = 0; i < 7; i++) await page.click('[data-bk="dec"]');
assert.equal(await page.$eval('[data-bk="n"]', (x) => x.value), "3");
assert.equal(await page.evaluate(() => window.SillyTavern.getContext().extensionSettings.presetAtelier.backupMax), 3);
await page.fill('[data-bk="n"]', "99"); await page.press('[data-bk="n"]', "Tab"); await page.waitForTimeout(100);
assert.equal(await page.$eval('[data-bk="n"]', (x) => x.value), "30", "上限 30");
await page.fill('[data-bk="n"]', "3"); await page.press('[data-bk="n"]', "Tab"); await page.waitForTimeout(100);
assert.equal(await page.$eval('[data-page=clean] [data-x="trim"]', (x) => x.textContent), "精简超出 (2)");
await hold(page, '[data-page=clean] [data-x="trim"]', true);
await page.waitForTimeout(400);
assert.match(await local(), /本地备份\s*3 份 · /);
await page.screenshot({ path: S + "m-4b-local-trim.png" });
await page.click(".pa-bk-set .pa-switch"); await page.waitForTimeout(150);
assert.equal(await page.evaluate(() => window.SillyTavern.getContext().extensionSettings.presetAtelier.autoBackup), false);
assert.match(await page.$eval(".pa-bk-set", (x) => x.innerText), /已关闭/);
assert.ok(await page.$eval('[data-bk="n"]', (x) => x.disabled), "关闭后份数不能改");
await page.screenshot({ path: S + "m-4c-local-off.png" });
await page.click(".pa-bk-set .pa-switch"); await page.waitForTimeout(150);
ok("本地备份：份数、长按精简、自动备份开关");
// 回到总览
await page.click('[data-page=clean] [data-top="overview"]'); await page.waitForTimeout(300);
assert.ok(await page.locator("[data-page=clean] .mdl-clean-overview").isVisible());
// 日落海岸
await page.evaluate(() => window.__presetAtelier.open("look")); await page.waitForTimeout(300);
await page.click('[data-theme-id="dusk"]'); await page.waitForTimeout(200);
await page.screenshot({ path: S + "m-5-dusk.png" });
await page.evaluate(() => window.__presetAtelier.open("organize")); await page.waitForTimeout(300);
await page.screenshot({ path: S + "m-6-dusk-organize.png" });
assert.deepEqual(errs, []);
console.log("清理其他几栏检查全部通过");
await browser.close();
