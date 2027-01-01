// 启动前禁用、重复激活和再次启用均使用同一份入口模块。
import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    let host;
    Object.defineProperty(window, "SillyTavern", {
      get: () => host,
      set(value) {
        host = value;
        const c = host.getContext();
        document.body.insertAdjacentHTML("beforeend", '<div id="preloader"></div>');
        window.commands = [];
        c.SlashCommandParser = { addCommandObject(cmd) { window.commands.push(cmd); } };
        c.SlashCommand = { fromProps: props => props };
        window.readyHandlers = new Set();
        const on = c.eventSource.on;
        c.eventSource.on = (ev, fn) => ev === c.eventTypes.APP_READY ? window.readyHandlers.add(fn) : on(ev, fn);
        c.eventSource.removeListener = (ev, fn) => window.readyHandlers.delete(fn);
        c.extensionSettings.presetAtelier = { customSetting: "keep" };
      }
    });
  });
  await page.goto("http://127.0.0.1:8765/test/site/index.html");
  await page.waitForFunction(() => window.readyHandlers?.size === 2);
  const start = await page.evaluate(async () => {
    const hooks = window.hooks = await import(document.querySelector('script[src*="index.js"]').src);
    const sync = hooks.onActivate() === undefined;
    hooks.onEnable();
    const count = window.readyHandlers.size;
    // 第一个监听只记录体检时间，第二个安排启动。
    const [diagnostics, stale] = window.readyHandlers;
    hooks.onDisable();
    const removed = window.readyHandlers.size === 1 && window.readyHandlers.has(diagnostics);
    stale();
    const stopped = !window.__presetAtelier;
    hooks.onEnable();
    document.querySelector("#preloader").remove();
    for (const handler of window.readyHandlers) handler();
    hooks.onDisable(); // 此时 initHost 仍在等待动态导入
    return { sync, count, removed, stopped };
  });
  assert.deepEqual(start, { sync: true, count: 2, removed: true, stopped: true });
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator("#pa-menu-entry").count(), 0);
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => { window.hooks.onEnable(); window.hooks.onActivate(); });
    await page.waitForFunction(() => window.__presetAtelier?.open);
    assert.equal(await page.evaluate(() => window.commands.length), 1);
    await page.evaluate(() => window.commands[0].callback());
    await page.locator("#pa-root").waitFor();
    assert.equal(await page.locator("#pa-menu-entry").count(), 1);
    assert.equal(await page.evaluate(() => {
      window.hooks.onDisable();
      window.commands[0].callback();
      return window.SillyTavern.getContext().extensionSettings.presetAtelier.customSetting;
    }), "keep");
    assert.equal(await page.locator("#pa-root, #pa-menu-entry, #pa-style, html.pa-open").count(), 0);
  }
  assert.deepEqual(errors, []);
  console.log("✓ 生命周期钩子同步返回，取消待启动任务，重新启用不重复注册命令，保留配置");
} finally { await browser.close(); }
