// 启动前禁用、重复激活和再次启用均使用同一份入口模块。
import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  // 仅给测试中的构建产物附加只读计数器，不向发布版暴露内部状态。
  await page.route(/\/index\.js\?\d+$/, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: await response.text() + `
      window.panelCounts = () => ({
        drafts: listeners.size, tokens: tkS.subs.size, balances: BAL.listeners.size,
        observers: panelObservers.size, roots: Number(!!rootEl) + Number(!!rootEl2),
        pages: Object.keys(pages).length, plan: !!planApi
      });` });
  });
  const cdp = await page.context().newCDPSession(page);
  // Chromium 直接读取活动监听，包含通过 AbortSignal 自动移除的监听。
  const globalCounts = async () => (await cdp.send("Runtime.evaluate", {
    includeCommandLineAPI: true, returnByValue: true,
    expression: `[window, document, visualViewport, ...window.mediaQueries].map(target =>
      Object.values(getEventListeners(target)).flat().length).reduce((n, v) => n + v, 0)`
  })).result.value;
  await page.addInitScript(() => {
    window.mediaQueries = [];
    const match = window.matchMedia.bind(window);
    window.matchMedia = query => {
      const mq = match(query);
      window.mediaQueries.push(mq);
      return mq;
    };
    const start = window.setInterval, stop = window.clearInterval;
    const intervals = new Set();
    window.setInterval = (...args) => {
      const id = start(...args);
      intervals.add(id);
      return id;
    };
    window.clearInterval = id => { intervals.delete(id); stop(id); };
    window.intervalCount = () => intervals.size;
  });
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
        const events = new Map();
        window.eventCount = () => [...events.values()].reduce((n, set) => n + set.size, 0);
        c.eventSource.emit = async (ev, ...args) => {
          for (const fn of events.get(ev) || []) await fn(...args);
        };
        const on = (ev, fn) => {
          if (!events.has(ev)) events.set(ev, new Set());
          events.get(ev).add(fn);
        };
        c.eventSource.on = (ev, fn) => ev === c.eventTypes.APP_READY ? window.readyHandlers.add(fn) : on(ev, fn);
        c.eventSource.removeListener = (ev, fn) => ev === c.eventTypes.APP_READY ? window.readyHandlers.delete(fn) : events.get(ev)?.delete(fn);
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
  const eventCount = await page.evaluate(() => window.eventCount());
  const baseline = await globalCounts();
  assert.ok(Number.isInteger(baseline));
  const intervals = await page.evaluate(() => window.intervalCount());
  // 首次挂载后，连续禁用再启用六次，最后再禁用并检查回收。
  for (let i = 0; i <= 6; i++) {
    await page.evaluate(() => { window.hooks.onEnable(); window.hooks.onActivate(); });
    await page.waitForFunction(() => window.__presetAtelier?.open);
    assert.equal(await page.evaluate(() => window.commands.length), 1);
    await page.evaluate(() => window.commands[0].callback());
    await page.locator("#pa-root").waitFor();
    assert.equal(await page.locator("#pa-menu-entry").count(), 1);
    const mounted = () => page.evaluate(() => [...document.querySelectorAll(".pa-page")].filter(p => p.childElementCount).map(p => p.dataset.page).sort());
    assert.equal((await mounted()).length, 1, "首开仅挂载当前页");
    await page.evaluate(() => window.__presetAtelier.open("organize"));
    await page.waitForFunction(() => !!document.querySelector('[data-page="organize"] .pa-list .pa-row'));
    assert.equal(await page.evaluate(async () => {
      const c = SillyTavern.getContext();
      const root = document.querySelector("#pa-root");
      (window.oldRoots ??= []).push(new WeakRef(root));
      const row = root.querySelector('[data-page="organize"] .pa-list .pa-row');
      for (let j = 0; j < 3; j++) {
        c.extensionSettings.presetAtelier.customCounter = j;
        await c.eventSource.emit(c.eventTypes.PRESET_CHANGED, { apiId: "openai" });
        await c.eventSource.emit(c.eventTypes.OAI_PRESET_CHANGED_AFTER);
        if (!row.isConnected) return false;
      }
      // 隐藏期间即使相关设置变了也不应重绘，显示后应准确失效。
      const name = window.__mock.live.preset_settings_openai;
      const settings = c.extensionSettings.presetAtelier;
      root.hidden = true;
      settings.mirrorIgnore = { [name]: true };
      await c.eventSource.emit(c.eventTypes.PRESET_CHANGED, { apiId: "openai" });
      if (!row.isConnected) return false;
      root.hidden = false;
      await c.eventSource.emit(c.eventTypes.PRESET_CHANGED, { apiId: "openai" });
      delete settings.mirrorIgnore;
      return !row.isConnected;
    }), true, "重复预设通知应复用原行，相关设置变化仅在显示时重绘");
    if (i === 0) {
      await page.evaluate(() => window.__presetAtelier.open("look"));
      assert.deepEqual(await mounted(), ["look", "organize"], "先打开设置不应创建连接或方案页");
    }
    const pair = i % 2 ? ["conn", "schemes"] : ["schemes", "conn"];
    for (const tab of ["books", ...pair, "clean"]) {
      await page.evaluate(k => window.__presetAtelier.open(k), tab);
      await page.locator(`[data-page="${tab}"]`).waitFor();
      if (tab === pair[0]) {
        const keys = await mounted();
        assert.ok(pair.every(k => keys.includes(k)), "方案和连接首次访问时一起挂载");
      }
    }
    if (i === 0) {
      for (const tab of ["rx", "cot", "vars", "aux", "reply", "suture", "health", "look", "clean"]) {
        await page.evaluate(k => window.__presetAtelier.open(k), tab);
      }
      assert.equal((await mounted()).length, 13);
      assert.equal((await page.evaluate(() => window.panelCounts())).balances, 1);
    }
    assert.equal(await page.evaluate(() => {
      const hold = document.querySelector('[data-page="organize"] [data-hdel]');
      hold.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      if (!hold.classList.contains("is-holding")) throw Error("未开始长按");
      window.hooks.onDisable();
      if (hold.classList.contains("is-holding")) throw Error("未取消长按");
      window.commands[0].callback();
      return window.SillyTavern.getContext().extensionSettings.presetAtelier.customSetting;
    }), "keep");
    assert.deepEqual(await page.evaluate(() => window.panelCounts()),
      { drafts: 0, tokens: 0, balances: 0, observers: 0, roots: 0, pages: 0, plan: false });
    assert.equal(await page.evaluate(() => window.intervalCount()), intervals);
    assert.equal(await globalCounts(), baseline);
    assert.equal(await page.evaluate(() => window.eventCount()), eventCount);
    assert.equal(await page.locator("#pa-root, #pa-menu-entry, #pa-style, #pa-settings, #pa-ball, html.pa-open").count(), 0);
    await page.evaluate(() => { window.mediaQueries.length = 0; });
  }
  // 等待最后一帧及短暂动画收尾，避免调试控制台自身保留 DOM。
  await cdp.send("Runtime.discardConsoleEntries");
  for (let attempt = 0; attempt < 12; attempt++) {
    await cdp.send("HeapProfiler.collectGarbage");
    if (await page.evaluate(() => window.oldRoots.every(r => !r.deref()))) break;
    await page.waitForTimeout(150);
  }
  assert.equal(await page.evaluate(() => window.oldRoots.some(r => r.deref())), false, "旧面板应可回收");
  assert.deepEqual(errors, []);
  console.log("✓ 六轮启停无订阅、定时器、全局监听或旧面板残留，预设通知按需重绘");
} finally { await browser.close(); }
