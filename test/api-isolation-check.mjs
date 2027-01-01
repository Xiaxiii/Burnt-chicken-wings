// E：请求超时后释放队列。G：全局代理、请求头、fetch 包装和原生旧名单不能污染站点。
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
try {
  const page = await browser.newPage();
  const errors = [], bodies = [], rotations = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (window !== top) return;
    const original = window.fetch;
    window.intercepted = 0;
    window.fetch = function (url, init) {
      if (String(url).endsWith("/chat-completions/status")) {
        window.intercepted++;
        return Promise.resolve(Response.json({ data: ["foreign"] }));
      }
      return original.call(window, url, init);
    };
  });
  await page.route("**/api/secrets/rotate", route => {
    rotations.push(route.request().postDataJSON().id);
    return route.fulfill({ status: 404 }); // 用模拟酒馆的 rotateSecret
  });
  await page.route("**/api/backends/chat-completions/status", async route => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) return; // 等客户端主动中止
    const key = await page.evaluate(() => window.currentKey());
    await route.fulfill({ json: { data: ["model-" + key] } });
  });
  await page.goto(process.env.PA_TEST_URL || "http://127.0.0.1:8765/test/site/index.html");
  await page.waitForFunction(() => window.__presetAtelier?.open);
  await page.evaluate(async () => {
    const { secret_state } = await import("/test/site/scripts/secrets.js");
    const keys = secret_state.api_key_custom;
    keys.push({ id: "a", active: true }, { id: "b" }, { id: "c" });
    window.currentKey = () => keys.find(k => k.active)?.id;
    const live = window.__mock.live;
    Object.assign(live, { reverse_proxy: "https://other.invalid", proxy_password: "other", custom_include_headers: "X-Other: other" });
    document.body.insertAdjacentHTML("beforeend", '<select hidden id="model_custom_select"><option value="other">other</option></select>');
    window.site = { id: "s", name: "A", source: "custom", url: live.custom_url, secretId: "a", models: ["cached"] };
    window.SillyTavern.getContext().extensionSettings.presetAtelier = { sites: [window.site], activeSiteId: "s" };
    window.__presetAtelier.open("conn");
  });
  const refresh = page.locator("[data-a=livefetch]");
  const models = () => page.evaluate(() => window.site.models);
  assert.deepEqual(await models(), ["cached"]);
  const start = Date.now();
  await refresh.click();
  await page.locator('.pa-toast[data-msg*="超时"]').waitFor({ timeout: 20000 });
  assert.ok(Date.now() - start >= 14900);
  assert.deepEqual(await models(), ["cached"]);
  await refresh.click();
  await page.waitForFunction(() => window.site.modelsFetched);
  assert.deepEqual(await models(), ["model-a"]);
  await page.evaluate(() => {
    window.site.keys = ["b", "c"].map(id => ({ id, secretId: id, models: [] }));
    window.site.keyId = "b";
    window.__presetAtelier.open("conn");
  });
  await refresh.click();
  await page.waitForFunction(() => window.site.keys.every(k => k.modelsFetched));
  assert.deepEqual(await page.evaluate(() => window.site.keys.map(k => k.models)), [["model-b"], ["model-c"]]);
  assert.deepEqual(rotations, ["b", "c", "a"]);
  assert.equal(await page.evaluate(() => window.currentKey()), "a");
  assert.equal(await page.evaluate(() => window.intercepted), 0);
  assert.equal(bodies.length, 4);
  for (const body of bodies) assert.deepEqual(body, { chat_completion_source: "custom", custom_url: "https://example.com/v1" });
  // 仅 customProviders 声明版本，同样支持直传。失效编号不应发往后台。
  await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    ctx.customProviders = { apiVersion: 1 };
    ctx.getRequestHeaders = () => ({});
    window.site.keys.push({ id: "gone", secretId: "gone", models: [] });
    for (const k of window.site.keys) k.modelsFetched = false;
  });
  const direct = [];
  await page.route("**/api/backends/chat-completions/status", async (route) => {
    const { secret_id } = route.request().postDataJSON();
    direct.push([secret_id, await page.evaluate(() => window.currentKey())]);
    await route.fulfill({ json: { data: ["direct-" + secret_id] } });
  });
  await refresh.click();
  await page.waitForFunction(() => window.site.keys[0].modelsFetched);
  assert.deepEqual(direct, [["b", "a"], ["c", "a"]]);
  assert.deepEqual(await page.evaluate(() => window.site.keys.map(k => k.models)), [["direct-b"], ["direct-c"], []]);
  assert.deepEqual(rotations, ["b", "c", "a"]);
  assert.equal(await page.evaluate(() => window.intercepted), 0);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
