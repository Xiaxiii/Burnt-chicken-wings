// 8765 静态服务。可传入原版 index.js 做相同的交互计时。
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import fixture from "./fixtures/performance.cjs";

const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
const errors = [];
async function check(file, groupSize) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    page.on("pageerror", e => errors.push(e.message));
    const code = readFileSync(file || new URL("../index.js", import.meta.url), "utf8");
    await page.route(/\/index\.js\?\d+$/, r => r.fulfill({ contentType: "application/javascript",
      body: code + "\nwindow.probe = { focus: id => pages.organize.focusIds([id]), pending: () => typeof pendingLists === 'undefined' ? 0 : pendingLists.size };" }));
    await page.route("**/zsx.json", r => r.fulfill({ json: fixture({ collapsed: false, groupSize }) }));
    await page.goto("http://127.0.0.1:8765/test/site/index.html");
    await page.waitForFunction(() => !!window.__presetAtelier?.open);
    const data = await page.evaluate(async regression => {
      const app = window.__presetAtelier, result = {};
      const frame = () => new Promise(r => requestAnimationFrame(r));
      const settle = async () => { do { await frame(); } while (probe.pending()); await frame(); };
      const check = (condition, name) => { if (!condition) throw Error(name); };
      const settings = SillyTavern.getContext().extensionSettings.presetAtelier;
      const live = window.__mock.live;
      settings.sutureLayout = "split";
      settings.sutureFold = { ["dst:" + live.preset_settings_openai]:
        live.extensions.baibaiToolkit.presetPromptGroups.groups.map(g => g.name + "\u00010") };
      app.open("organize");
      const page = document.querySelector("[data-page=organize]"), list = page.querySelector(".pa-list");
      const count = () => list.querySelectorAll(".pa-row").length;
      const fold = () => page.querySelector("[data-tool=fold]").click();
      const search = page.querySelector(".pa-find");
      const query = value => {
        search.value = value;
        // 计时排除输入防抖，只同步触发搜索回调。
        const timer = window.setTimeout;
        window.setTimeout = (fn, ms, ...args) => ms === 120 ? (fn(...args), 0) : timer(fn, ms, ...args);
        try { search.dispatchEvent(new Event("input", { bubbles: true })); }
        finally { window.setTimeout = timer; }
      };
      const measure = async (key, action, size) => {
        const start = performance.now();
        action();
        result[key] = performance.now() - start;
        result[key+"Rows"] = size();
        await settle();
        result[key+"Done"] = performance.now() - start;
        result[key+"Total"] = size();
      };
      await settle();
      check(count() === 1200, "初始列表不完整");
      fold();
      await settle();
      check(!count(), "未折叠");
      await measure("expand", fold, count);
      await measure("search", () => query("性能条目"), count);
      check([...list.querySelectorAll(".pa-row")].every((r,i) => r.dataset.id === "perf-"+i) && count() === 1200, "搜索顺序");
      if (regression) {
        check(list.querySelectorAll(".pa-group").length === 1, "超长分组被拆开");
        list.scrollTop = 16000;
        const top = list.scrollTop;
        query("");
        check(top > 0 && list.scrollTop === top, "滚动位置");
        list.scrollTop = 0;
        fold(); fold(); fold();
        await settle();
        check(!count() && !probe.pending(), "旧分片越代追加");
        fold();
        const first = list.querySelector(".pa-row");
        app.flushPendingList();
        check(first.isConnected && count() === 1200 && !probe.pending(), "原地刷完");
        fold(); fold();
        page.querySelector("[data-sel=all]").click();
        check(list.querySelectorAll(".pa-row.pa-sel").length === 1200, "全选");
        page.querySelector("[data-sel=none]").click();
        fold(); fold();
        probe.focus("perf-1199");
        check(list.querySelector('[data-id="perf-1199"].pa-flash'), "高亮末行");
      }
      await settle();
      await measure("cot", () => app.open("cot"), () => document.querySelectorAll(".pa-cov").length);
      await measure("suture", () => app.open("suture"), () => document.querySelectorAll(".pa-dst-list .pa-row").length);
      if (regression) {
        app.open("organize");
        list.scrollTop = 0;
        await new Promise(r => setTimeout(r, 1800));
        fold(); fold();
        check(probe.pending() > 0, "销毁前应有任务");
        app.destroy();
        await frame();
        check(!probe.pending() && !list.isConnected && count() === 100, "销毁后追加");
      }
      return result;
    }, groupSize === 1200);
    assert.deepEqual(errors, []);
    for (const key of ["expand", "search", "suture"]) {
      assert.equal(data[key+"Rows"], file ? 1200 : 100, key);
      assert.equal(data[key+"Total"], 1200, key);
    }
    if (groupSize === 100) {
      assert.equal(data.cotTotal, 732, "思维链未提及条目总数");
      assert.equal(data.cotRows, file ? 732 : 100, "思维链首批条目");
    }
    return data;
  } finally { await page.close(); }
}
try {
  console.log("超长单组", await check(null, 1200));
  if (!process.argv[2]) console.log("十二组", await check(null, 100));
  else {
    const samples = { before: [], after: [] };
    for (let i = 0; i < 5; i++) {
      for (const version of i % 2 ? ["after","before"] : ["before","after"]) {
        samples[version].push(await check(version === "before" ? process.argv[2] : null, 100));
      }
    }
    for (const [name, values] of Object.entries(samples)) {
      console.log(name, Object.fromEntries(Object.keys(values[0]).map(k => [k, +values.map(x => x[k]).sort((a,b) => a-b)[2].toFixed(1)])));
    }
    assert.equal(samples.before[0].cotTotal, samples.after[0].cotTotal);
  }
} finally { await browser.close(); }
