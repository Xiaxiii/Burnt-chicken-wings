// 编辑当前站点后，候选列表、当前模型和分组应立即同步到酒馆。
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
try {
  for (const kind of ["single", "inherited", "multi"]) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors = [], requests = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const models = { a: ["a-one", "a-two"], b: ["b-one", "b-two"] };
    await page.route("**/api/secrets/rotate", (r) => r.fulfill({ status: 404 }));
    await page.route("**/api/backends/chat-completions/status", async (r) => {
      const body = r.request().postDataJSON();
      const key = await page.evaluate(() => window.activeKey());
      requests.push([key, body.secret_id]);
      await r.fulfill({ json: { data: models[key] } });
    });
    await page.goto(process.env.PA_TEST_URL || "http://127.0.0.1:8765/test/site/index.html");
    await page.waitForFunction(() => window.__presetAtelier?.open);
    await page.evaluate(async (kind) => {
      const { secret_state } = await import("/test/site/scripts/secrets.js");
      const keys = secret_state.api_key_custom;
      keys.push({ id: "a", active: true }, { id: "b" });
      window.activeKey = () => keys.find((k) => k.active)?.id;
      document.body.insertAdjacentHTML("beforeend", '<div hidden><input id="custom_model_id" value="old"><select id="model_custom_select"><option>old</option></select></div>');
      const live = window.__mock.live;
      live.custom_model = "old";
      const site = { id: "s", name: "测试站", source: "custom", url: live.custom_url };
      if (kind === "multi") {
        site.keyId = "g1";
        site.keys = [{ id: "g1", name: "甲", secretId: "a", model: "old" }, { id: "g2", name: "乙", secretId: "b", model: "old" }];
      } else Object.assign(site, { secretId: kind === "single" ? "a" : null, model: "old" });
      const c = window.SillyTavern.getContext();
      c.extensionSettings.presetAtelier = { sites: [site], activeSiteId: site.id };
      window.currentSite = () => c.extensionSettings.presetAtelier.sites[0];
      window.__presetAtelier.open("conn");
    }, kind);
    const multi = kind === "multi";
    const edit = () => page.locator(".pa-live [data-a=edit]").click();
    const sheet = page.locator(".pa-sheet-mask:not(.pa-out)").last();
    const refresh = async () => {
      await sheet.locator("[data-f=fetch]").click();
      await sheet.locator("[data-f=fetch]:enabled").waitFor();
    };
    const save = async () => {
      await sheet.getByRole("button", { name: "保存", exact: true }).click();
      await sheet.waitFor({ state: "hidden" });
    };
    const options = () => page.locator("#model_custom_select option").evaluateAll((a) => a.map((x) => x.value).filter(Boolean));
    await edit();
    await refresh();
    await save();
    assert.deepEqual(await options(), models.a);
    assert.equal(await page.evaluate(() => window.activeKey()), "a");
    if (kind === "inherited") assert.equal(await page.evaluate(() => window.currentSite().modelsSecretId), "a");
    await page.locator("[data-a=livemodel]").click();
    const choices = sheet.locator(multi ? ".pa-kname" : ".pa-mpick-item");
    await choices.first().waitFor();
    assert.deepEqual(await choices.evaluateAll((a) => a.map((x) => x.dataset.m).sort()), multi ? [...models.a, ...models.b] : models.a);
    await page.keyboard.press("Escape");
    await page.locator(".pa-mpick").waitFor({ state: "detached" });
    const target = multi ? "b-two" : "a-two";
    await edit();
    await sheet.locator("[data-f=modelbtn]").click();
    if (multi) await sheet.locator(".pa-krow", { hasText: target }).locator(".pa-kchip").click();
    else await sheet.locator('.pa-mpick-item[data-m="a-two"]').click();
    await sheet.locator("[data-f=modelbtn]").waitFor();
    await save();
    await page.waitForFunction((model) => document.querySelector(".pa-live-model").textContent.includes(model), target);
    await page.waitForTimeout(2600);
    await page.evaluate(() => window.__presetAtelier.open("conn"));
    const site = await page.evaluate(() => window.currentSite());
    if (multi) assert.equal(site.keyId, "g2");
    assert.equal(multi ? site.keys[1].model : site.model, target);
    assert.equal(await page.locator("#custom_model_id").inputValue(), target);
    assert.equal(await page.evaluate(() => window.__mock.live.custom_model), target);
    assert.ok((await page.locator(".pa-live-model").innerText()).includes(target));
    assert.deepEqual(await options(), multi ? models.b : models.a);
    assert.deepEqual(requests, multi ? [["a", "a"], ["b", "b"]] : [["a", kind === "single" ? "a" : undefined]]);
    models.a.push("a-new");
    await edit();
    await refresh();
    await sheet.locator(".pa-sheet-x").click();
    await sheet.getByText("有未保存的修改").waitFor();
    await sheet.getByRole("button", { name: "放弃", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => (window.currentSite().keys?.[0] || window.currentSite()).models), ["a-one", "a-two"]);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
