// 收藏条目端到端检查：整理页多选加入收藏、左上角暖黄短条、缝合来源「收藏」跨预设缝入、预览编辑与移出收藏
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { choose, chooseSrcType } from "./choose.mjs";

const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
page.setDefaultTimeout(6000);
const errors = [];
page.on("pageerror", e => { errors.push(e.message); console.error(e); });

const active = ".pa-sheet-mask:not(.pa-out)";
const top = () => page.locator(active).last();

try {
  await page.goto((process.env.PDIFF_SITE || "http://127.0.0.1:8765") + "/test/site/index.html");
  await page.waitForFunction(() => window.__presetAtelier?.open);

  await page.evaluate(() => {
    const m = window.__mock, ctx = window.SillyTavern.getContext(), pm = ctx.getPresetManager();
    const p = (id, name, content, extra = {}) => ({ identifier: id, name, content, role: "system", injection_position: 0, injection_depth: 4, injection_order: 100, injection_trigger: [], ...extra });
    const presetA = {
      prompts: [
        p("a1", "防抢话CoT", "<cot>严禁替用户说话或做决定</cot>", { injection_position: 1, injection_depth: 2, injection_order: 80 }),
        p("a2", "文风微调", "保持克制自然描写。"),
        p("a3", "关闭条收藏测试", "<extra>按需开启的补充规则</extra>")
      ],
      prompt_order: [{ character_id: 100001, order: [{ identifier: "a1", enabled: true }, { identifier: "a2", enabled: true }, { identifier: "a3", enabled: false }] }],
      extensions: { baibaiToolkit: { presetPromptGroups: { groups: [{ id: "g1", name: "核心规则" }], prompts: { a1: { groupId: "g1" }, a2: { groupId: "g1" }, a3: { groupId: "g1" } } } } }
    };
    const presetB = {
      prompts: [
        p("b1", "基础设定", "这是完全独立的预设 B。"),
        p("b2", "结尾规范", "自然收尾。")
      ],
      prompt_order: [{ character_id: 100001, order: [{ identifier: "b1", enabled: true }, { identifier: "b2", enabled: true }] }],
      extensions: {}
    };
    m.names.push("预设A", "预设B");
    m.presets.push(presetA, presetB);
    Object.assign(m.live, structuredClone(presetA), { preset_settings_openai: "预设A" });
    const pn = Object.fromEntries(m.names.map((n, i) => [n, i]));
    ctx.getPresetManager = () => ({ ...pm, findPreset: n => pn[n], getPresetList: () => ({ presets: m.presets, preset_names: pn }) });
    ctx.extensionSettings.presetAtelier.favorites = [];
    ctx.extensionSettings.presetAtelier.sutureLayout = "split";
    window.__presetAtelier.open("organize");
  });

  // 1. 整理页进入多选（点「整理」按钮），选两条（一开一关）→ 点 ⋯ → 加入收藏
  await page.locator('[data-page="organize"] .pa-row[data-id="a1"]').waitFor();
  await page.locator(".pa-org-mode").click();
  await page.locator('[data-page="organize"] .pa-row[data-id="a1"]').click();
  await page.locator('[data-page="organize"] .pa-row[data-id="a3"]').click();
  await page.locator('[data-page="organize"] .pa-selbar [data-sel="more"]').click();
  await top().locator(".pa-pick-item").filter({ hasText: "加入收藏" }).click();

  // 校验左上角暖黄短条 (.pa-fav) 挂载且不遮挡开启态蓝条
  const a1Fav = page.locator('[data-page="organize"] .pa-row[data-id="a1"]');
  const a2Row = page.locator('[data-page="organize"] .pa-row[data-id="a2"]');
  const a3Fav = page.locator('[data-page="organize"] .pa-row[data-id="a3"]');
  assert.ok(await a1Fav.evaluate(el => el.classList.contains("pa-fav")));
  assert.ok(!(await a2Row.evaluate(el => el.classList.contains("pa-fav"))));
  assert.ok(await a3Fav.evaluate(el => el.classList.contains("pa-fav")));

  // 检查伪元素几何（::after 3×7px 暖黄在左上，::before 开启蓝条 top: 13px 不重叠）
  const bars = await a1Fav.evaluate(el => {
    const after = getComputedStyle(el, "::after");
    const before = getComputedStyle(el, "::before");
    return {
      afterTop: parseFloat(after.top),
      afterH: parseFloat(after.height),
      afterW: parseFloat(after.width),
      beforeTop: parseFloat(before.top)
    };
  });
  assert.equal(bars.afterW, 3);
  assert.equal(bars.afterH, 6);
  assert.ok(bars.afterTop + bars.afterH < bars.beforeTop, JSON.stringify(bars));

  // 再次选中已收藏的条目，⋯ 菜单应动态变为「取消收藏」而非同时堆两个按钮
  await page.locator(".pa-org-mode").click();
  await a1Fav.click();
  await page.locator('[data-page="organize"] .pa-selbar [data-sel="more"]').click();
  assert.equal(await top().locator(".pa-pick-item").filter({ hasText: "取消收藏" }).count(), 1);
  assert.equal(await top().locator(".pa-pick-item").filter({ hasText: "加入收藏" }).count(), 0);
  await page.keyboard.press("Escape");
  await page.locator('[data-page="organize"] .pa-selbar [data-sel="none"]').click();
  console.log("✓ 1 整理页多选加入收藏、左上角暖黄短条与动态菜单");

  // 2. 切到缝合页，来源选「收藏」，目标选「预设B」，验证独立快照编辑与跨预设缝合
  await page.locator('.pa-tabs [data-nav="suture"]').click();
  await chooseSrcType(page, "fav");
  await choose(page, ".pa-dst-picker .pa-namebtn", "预设B");
  assert.equal(await page.locator('[data-page="suture"] .pa-src-list .pa-row[data-fid]').count(), 2);

  // 编辑收藏快照，确认不影响原预设A
  await page.locator('[data-page="suture"] .pa-src-list .pa-row[data-fid]').filter({ hasText: "防抢话CoT" }).locator('[data-act="peek"]').click();
  await top().locator('[data-f="content"]').fill("<cot>严禁替用户说话或做决定（已更新收藏版）</cot>");
  await top().locator(".pa-sheet-actions .pa-btn-primary").click();
  await page.locator(".pa-sheet-mask").waitFor({ state: "detached" });
  const origA = await page.evaluate(() => window.__mock.presets[window.__mock.names.indexOf("预设A")].prompts.find(p => p.identifier === "a1").content);
  assert.equal(origA, "<cot>严禁替用户说话或做决定</cot>");

  // 勾选收藏条目并缝进预设B
  await page.locator('[data-page="suture"] .pa-src-list .pa-row[data-fid]').filter({ hasText: "防抢话CoT" }).click();
  await page.locator('[data-page="suture"] .pa-dst-list .pa-row').filter({ hasText: "基础设定" }).click();
  await page.locator('[data-page="suture"] [data-st="go"]').click();
  await top().locator(".pa-sheet-actions .pa-btn-primary").click();
  await page.locator(".pa-sheet-mask").waitFor({ state: "detached" });

  const stitchedB = await page.evaluate(() => {
    const b = window.__mock.presets[window.__mock.names.indexOf("预设B")];
    return b.prompts.find(p => p.name === "防抢话CoT");
  });
  assert.ok(stitchedB, "收藏条目应已缝入预设B");
  assert.equal(stitchedB.content, "<cot>严禁替用户说话或做决定（已更新收藏版）</cot>");
  console.log("✓ 2 缝合来源「收藏」独立编辑并跨预设缝入预设B");

  // 3. 在预览弹窗内长按「移出收藏」，验证收藏列表与整理页左上角暖黄短条同步清除
  await page.locator('[data-page="suture"] .pa-src-list .pa-row[data-fid]').filter({ hasText: "关闭条收藏测试" }).locator('[data-act="peek"]').click();
  const delBtn = top().locator(".pa-sheet-actions button").filter({ hasText: "移出收藏" });
  await delBtn.hover();
  await page.mouse.down();
  await page.waitForTimeout(1150);
  await page.mouse.up();
  await page.locator(".pa-sheet-mask").waitFor({ state: "detached" });
  assert.equal(await page.locator('[data-page="suture"] .pa-src-list .pa-row[data-fid]').count(), 1);

  await page.locator('.pa-tabs [data-nav="preset"]').click();
  // 缝合把焦点预设切到了「预设B」，刚缝进去的「防抢话CoT」与收藏快照一致，自动带左上角暖黄短条
  const bStitched = page.locator('[data-page="organize"] .pa-row').filter({ hasText: "防抢话CoT" });
  await bStitched.waitFor();
  assert.ok(await bStitched.evaluate(el => el.classList.contains("pa-fav")));
  // 切回「预设A」：a1 仍有收藏标记，已移出收藏的 a3 标记已同步清除
  await choose(page, '[data-page="organize"] .pa-picker-slot .pa-namebtn', "预设A");
  await page.locator('[data-page="organize"] .pa-row[data-id="a1"]').waitFor();
  assert.ok(await page.locator('[data-page="organize"] .pa-row[data-id="a1"]').evaluate(el => el.classList.contains("pa-fav")));
  assert.ok(!(await page.locator('[data-page="organize"] .pa-row[data-id="a3"]').evaluate(el => el.classList.contains("pa-fav"))));
  assert.deepEqual(errors, []);
  console.log("✓ 3 移出收藏与跨预设左上角标记同步正确");
} finally {
  await browser.close();
}
