// 先启动 8765 静态服务，再运行 node test/entry-benchmark.mjs <改动前的 index.js>。
// 使用同一个 Chromium，交替测量全新页面的同步交互，排除宿主后台自动保存。
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fixture from "./fixtures/performance.cjs";

const bundles = { before: readFileSync(process.argv[2]), after: readFileSync(new URL("../index.js", import.meta.url)) };
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
const samples = { before: [], after: [] };
const repeat = process.argv.includes("--repeat");
async function measure(version) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.route(/\/index\.js\?\d+$/, route => route.fulfill({ contentType: "application/javascript", body: bundles[version] }));
    await page.route("**/zsx.json", route => route.fulfill({ json: fixture({ collapsed: false }) }));
    await page.goto("http://127.0.0.1:8765/test/site/index.html");
    await page.waitForFunction(() => !!window.__presetAtelier?.open);
    const result = await page.evaluate(async repeat => {
      const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const c = SillyTavern.getContext();
      const first = performance.now();
      window.__presetAtelier.open("organize");
      const open = performance.now() - first;
      const list = document.querySelector("[data-page=organize] .pa-list");
      const firstRows = list.querySelectorAll(".pa-row").length;
      window.__presetAtelier.flushPendingList?.();
      const full = performance.now() - first;
      const count = list.querySelectorAll(".pa-row").length;
      await frame();
      const event = performance.now();
      await c.eventSource.emit(c.eventTypes.PRESET_CHANGED, { apiId: "openai", name: window.__mock.live.preset_settings_openai });
      const notice = performance.now() - event;
      await frame();
      const row = list.querySelector('[data-id="perf-0"]');
      row.querySelector("[data-act=peek]").click();
      await frame();
      const saves = [];
      for (let i = 0; i < (repeat ? 10 : 1); i++) {
        const input = document.querySelector(".pa-editpane [data-f=content]");
        const name = i ? "连续编辑" + i : "新版正文";
        input.value = `{{addvar::${name}::更新规则}}`;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await frame();
        const button = document.querySelector("[data-ep=save]");
        const start = performance.now();
        button.click();
        saves.push(performance.now() - start);
        if (!list.querySelector('[data-id="perf-0"]').textContent.includes(name)) throw Error("未保存");
      }
      return { open, firstRows, full, notice, save: saves[0], count, repeated: saves.slice(1) };
    }, repeat);
    assert.equal(result.count, 1200);

    return result;
  } finally { await page.close(); }
}
try {
  // --repeat 额外比较同一面板的后续九次正文保存，首次保存只用于预热。
  if (repeat) {
    for (const version of ["before", "after"]) {
      const { repeated } = await measure(version);
      console.log(version, "subsequent saves, median of 9 (ms)", repeated.sort((a,b) => a-b)[4].toFixed(2));
    }
  } else {
    for (let i = 0; i <= 9; i++) {
      for (const version of i % 2 ? ["after", "before"] : ["before", "after"]) {
        const result = await measure(version);
        if (i) samples[version].push(result);
      }
    }
    console.log(browser.version(), "1280x900, 1200 rows, median of 9 (ms)");
    for (const [version, rows] of Object.entries(samples)) {
      const median = key => rows.map(r => r[key]).sort((a,b) => a-b)[4].toFixed(2);
      console.log(version, { save: median("save"), open: median("open"), notice: median("notice"), firstRows: median("firstRows"), full: median("full") });
    }
  }
} finally { await browser.close(); }
