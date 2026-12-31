// 大批量查询的权限、失败回退、局部刷新和取消。所有站点均用模拟响应。
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  let finds = 0, proxies = 0, direct = 0, models = 0, stalled = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/secrets/find", (r) => {
    finds++;
    return r.fulfill({ status: 403 });
  });
  await page.route("https://cors.example/**", (r) => {
    direct++;
    return r.abort();
  });
  await page.route("**/proxy/**", (r) => {
    proxies++;
    return r.fulfill({ status: 404 });
  });
  await page.route("**/api/backends/chat-completions/status", async (r) => {
    const { custom_url: url } = r.request().postDataJSON();
    if (!url.endsWith("#")) {
      if (++models === 1) return; // 模型请求始终无响应
      return r.fulfill({ json: { data: ["recovered"] } });
    }
    if (url.startsWith("https://cors.example/")) return r.fulfill({ status: 502 });
    if (url.startsWith("https://stall.example/")) { stalled++; return; }
    await new Promise((resolve) => setTimeout(resolve, 25));
    await r.fulfill({ json: url.includes("subscription") ? { hard_limit_usd: 12 } : { total_usage: 100 } });
  });
  await page.goto(process.env.PA_TEST_URL || "http://127.0.0.1:8765/test/site/index.html");
  await page.waitForFunction(() => window.__presetAtelier?.open);
  await page.evaluate(async () => {
    const { secret_state } = await import("/test/site/scripts/secrets.js");
    const live = window.__mock.live;
    const sites = Array.from({ length: 56 }, (_, i) => ({
      id: "s" + i, name: "站点" + i, source: "custom", secretId: "k" + i,
      url: i === 0 ? live.custom_url : i === 1 ? "https://cors.example/v1" : i === 55 ? "https://stall.example/v1" : `https://s${i}.example/v1`
    }));
    sites[2].acct = { uid: "2", secretId: "acct" };
    secret_state.api_key_custom.push(...sites.map((s, i) => ({ id: s.secretId, active: i === 0 })));
    localStorage.setItem("presetAtelier:keycopy:default-user:k1", "local");
    window.SillyTavern.getContext().extensionSettings.presetAtelier = { sites, activeSiteId: "s0" };
    window.__presetAtelier.open("conn");
    window.messages = [];
    window.toastr = Object.fromEntries(["success", "warning", "error", "info"].map((k) => [k, (text) => window.messages.push(text)]));
  });
  const all = page.locator("[data-a=balall]");
  const stop = page.locator("[data-a=balstop]");
  const refresh = page.locator("[data-a=livefetch]");
  await all.waitFor();
  await page.evaluate(() => {
    window.cards = [...document.querySelectorAll(".pa-sitecard")];
    window.redraws = 0;
    new MutationObserver(() => window.redraws++).observe(document.querySelector(".pa-plan-opts"), { childList: true });
  });
  const reused = () => page.evaluate(() => window.cards.length === 56 && window.cards.every((card) => card.isConnected));
  assert.equal(await stop.count(), 0);
  await all.click();
  await stop.waitFor();
  assert.ok(await all.isDisabled());
  await page.waitForFunction(() => document.querySelector(".wallet-lbl").textContent === "55/56");
  assert.equal(finds, 1);
  assert.equal(proxies, 1);
  assert.equal(direct, 1);
  assert.ok(stalled > 0);
  assert.equal(await page.evaluate(() => window.redraws), 0);
  assert.ok(await reused());
  assert.match(await page.locator('.pa-sitecard[data-id="s3"]').innerText(), /余额 \$11\.00/);
  await refresh.click();
  assert.ok(await refresh.isDisabled());
  await stop.click();
  await page.locator("[data-a=balall]:enabled").waitFor({ timeout: 1200 });
  assert.equal(await stop.count(), 0);
  assert.equal(await all.locator(".wallet-lbl").textContent(), "");
  assert.ok(await reused());
  await page.waitForFunction(() => window.messages.some((m) => m.includes("已停止查询余额")));
  assert.ok(!await page.evaluate(() => window.messages.some((m) => /已更新|已查询|查询失败/.test(m))));
  await page.locator("[data-a=livefetch]:enabled").waitFor({ timeout: 23000 });
  assert.ok(await page.evaluate(() => window.messages.some((m) => m.includes("超时"))));
  await refresh.click();
  await page.waitForFunction(() => window.SillyTavern.getContext().extensionSettings.presetAtelier.sites[0].models?.[0] === "recovered");
  assert.ok(await refresh.isEnabled());
  assert.ok(await all.isEnabled());
  assert.equal(models, 2);
  assert.equal(await page.evaluate(() => window.redraws), 0);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
