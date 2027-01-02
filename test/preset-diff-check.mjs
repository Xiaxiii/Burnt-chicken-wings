// 操作真实构建产物。只用合成预设，测试页模拟宿主列表和写入返回值。
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { choose, chooseSrcType } from "./choose.mjs";
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
page.setDefaultTimeout(6000);
const errors = [], saved = [];
page.on("pageerror", e => { errors.push(e.message); console.error(e); });
let fail = false;
await page.route("**/api/presets/save", async route => {
  const data = route.request().postDataJSON();
  saved.push(data);
  await route.fulfill({ status: fail ? 500 : 200, json: { name: data.name } });
});
const old = "长名称·四季写作与视角选择【旧版】v2.7.19", neu = "长名称·四季写作与视角选择【新版】v3.0.25";
const active = ".pa-sheet-mask:not(.pa-out)";
const diff = page.locator(active + " .pa-pdiff");
const top = () => page.locator(active).last();
const pd = key => diff.locator(`[data-pd="${key}"]`).first();
const row = name => diff.locator(".pa-pdiff-row").filter({ has: page.getByText(name, { exact: true }) }).first();
const action = name => row(name).locator("[data-pd=action]");
const head = name => diff.locator(".pa-pdiff-head").filter({ hasText: name }).first();
const expand = name => row(name).locator("[data-pd=expand]").click();
const primary = () => top().locator(".pa-sheet-actions .pa-btn-primary").click();
const count = async n => assert.equal(await diff.locator(".pa-pdiff-foot span").innerText(), `已改 ${n} 条`);
const esc = () => page.keyboard.press("Escape");
async function open() {
  await page.click('[data-st="srcmenu"]');
  await top().locator(".pa-pick-item").filter({hasText:"搬到新版"}).click();
  await diff.waitFor();
}
const quick = async () => { await pd("quick").click(); await primary(); };
try {
  await page.goto((process.env.PDIFF_SITE || "http://127.0.0.1:8765") + "/test/site/index.html");
  await page.waitForFunction(() => window.__presetAtelier?.open);
  await page.evaluate(([old,neu]) => {
    const m = window.__mock, ctx = window.SillyTavern.getContext(), pm = ctx.getPresetManager();
    const p = (id, name, content = name) => ({ identifier:id, name, content, role:"user", injection_position:1, injection_depth:0, injection_order:55, injection_trigger:["normal"] });
    const preset = legacy => {
      const prompts = Array.from({length:7},(_,i) => p("k"+i,"选项"+i));
      prompts.push(p("chatHistory","聊天记录"), p("text","正文试读",legacy
        ? "首段相同\n  东边旧文\n共有的中间段\n早上好\n<img onerror=alert(1)>"
        : "首段相同\n  东边新文\n共有的中间段\n晚上好\n<img onerror=alert(1)>"),
        p("shape","外壳",legacy ? "旧文字" : "{{addvar::风格::新文字}}"),
        p("long","长文", "中".repeat(4200) + (legacy ? "旧" : "新") + "\n相同\n" + (legacy ? "短旧" : "短新")));
      if (legacy) for (let i=0;i<6;i++) prompts.push(p("m"+i,"附加"+i, i === 0 ? "显示 <status>状态</status>" : i === 4 ? "<guide>保持第三人称视角与细节描写</guide>" : "独有段落"+i));
      else prompts.push(p("added","新增规则","<guide>保持第三人称视角与细节描写</guide>\n额外补充新功能"));
      const groups = [{id:"a",name:"风格",enabled:false},{id:"b",name:"写作"},{id:"c",name:"附录"}];
      const info = Object.fromEntries(prompts.map(o => [o.identifier,{ groupId:o.identifier.startsWith("k") || o.identifier === "chatHistory" ? "a" : o.identifier.startsWith("m") ? "c" : "b" }]));
      const extensions = {custom:{unknown:false},baibaiToolkit:{presetPromptGroups:{groups:legacy ? groups : groups.slice(0,2),prompts:info}}};
      if (legacy) {
        extensions.presetAtelier = {stitched:[{id:"m0",cot:1},{id:"m1"},{id:"m2"}]};
        extensions.regex_scripts = [{ id:"rx",scriptName:"状态显示",findRegex:"/<status>(.*?)<\\/status>/g",replaceString:"$1",placement:[2],markdownOnly:true }];
      }
      return {prompts, extensions, prompt_order:[{character_id:100001,order:prompts.map(o => ({identifier:o.identifier,enabled:legacy ? o.identifier!=="m1" : !o.identifier.startsWith("k") && o.identifier!=="shape"}))}]};
    };
    window.__old = preset(true);
    m.names.push(old,neu,neu+" · 迁移");
    m.presets.push(window.__old,preset(false),preset(false));
    Object.assign(m.live,structuredClone(m.presets[m.names.indexOf(neu)]),{preset_settings_openai:neu});
    const pn = Object.fromEntries(m.names.map((n,i) => [n,i]));
    ctx.getPresetManager = () => ({...pm, findPreset:n=>pn[n], selectPreset:i=>{ m.names[i]=Object.keys(pn).find(k=>pn[k]===i); return pm.selectPreset(i); }, getPresetList: () => {
      for (const [n,i] of Object.entries(pn)) m.names[i] = n;
      return {presets:m.presets,preset_names:pn};
    }, savePreset:async (name, data) => {
      if (window.__failDirect) throw new Error("写入模拟失败");
      await pm.savePreset(name,data);
    }});
    ctx.extensionSettings.presetAtelier.sutureLayout="split";
    ctx.extensionSettings.preset_allowed_regex={openai:[neu]};
    window.__presetAtelier.open("suture");
  },[old,neu]);
  await choose(page,".pa-src-name",old);
  await open();
  assert.equal(await diff.locator(".pa-pdiff-row").count(),0);
  assert.equal(await page.locator(".pa-tabs").isVisible(),false);
  assert.ok(await pd("undo").isDisabled());
  assert.ok(await pd("preview").isDisabled());
  for (const [width,height] of [[320,568],[568,320],[390,844],[844,390],[430,932],[932,430],[1440,900],[900,1440]]) {
    await page.setViewportSize({width,height});
    const bounds = await diff.evaluate(el => {
      const scroll = el.querySelector(".pa-pdiff-scroll"), foot = el.querySelector(".pa-pdiff-foot");
      return [el.scrollWidth-el.clientWidth,scroll.clientHeight,foot.getBoundingClientRect().bottom,innerHeight];
    });
    assert.ok(bounds[0] <= 1 && bounds[1]>40 && bounds[2]<=bounds[3]+1, JSON.stringify({width,height,bounds}));
    if ([320,390,1440].includes(width)) await page.screenshot({path:`test/shots/pdiff-${width}.png`});
  }
  await page.setViewportSize({width:390,height:844});
  await diff.locator("[data-tab=toggle]").click();
  await diff.locator("[data-only]").check();
  await diff.locator("[type=search]").fill("选项2");
  await quick(); await count(1);
  await pd("undo").click(); await count(0);
  await diff.locator("[type=search]").fill("");
  await diff.locator("[data-only]").uncheck();
  await diff.locator("[data-tab=all]").click();
  // 快速迁移里的跳过提示行可直达本次跳过的待核对，返回后保留勾选并重算
  await pd("quick").click();
  await top().locator("[data-qskip]").click();
  assert.match(await top().innerText(), /待核对 3 条/);
  await top().getByText("返回对比").click();
  assert.ok(await top().locator('input[name="same"]').isChecked());
  await primary(); await count(10);
  assert.equal(await diff.locator(".pa-pdiff-row").count(),0);
  assert.match(await pd("checks").innerText(),/待核对 3/);
  console.log("✓ 1 横竖屏、折叠组、组合筛选和快速迁移");
  await pd("checks").click();
  for (const [i,act] of ["ignore","keep","move"].entries()) {
    await top().locator(".pa-pdiff-head").filter({hasText:"附加"+(3+i)}).click();
    assert.match(await diff.locator(".pa-pdiff-notice").innerText(),new RegExp("待核对 "+(3-i)));
    await top().locator(`[data-review-act="${act}"]`).click();
  }
  await top().getByText("返回对比").click();
  await count(11);
  assert.ok(await diff.locator(".pa-pdiff-notice").isHidden());
  await pd("undo").click(); await count(10);
  assert.match(await pd("checks").innerText(),/待核对 1/);
  await head("附录").click();
  await expand("附加0");
  const pos = row("附加0").locator("[data-pd=position]");
  await pos.click();
  assert.ok(await top().locator(".pa-pdiff-drawer").isVisible());
  assert.equal(await top().locator(".pa-pick-item:disabled").count(),2);
  await esc();
  assert.ok(await pos.evaluate(e => e === document.activeElement));
  await action("附加0").click(); await count(9);
  await action("附加0").click(); await count(10);
  await head("附录").click();
  console.log("✓ 2 核对、撤销和位置选择");
  await head("写作").click();
  await expand("正文试读");
  const text = row("正文试读"), oldRadio = text.locator("[data-version=old]:visible").first(), newRadio = text.locator("[data-version=new]:visible").first();
  assert.equal(await text.locator("img").count(),0);
  assert.equal(await text.locator(".pa-pdiff-same:visible").count(),3);
  assert.equal(await newRadio.getAttribute("aria-checked"),"true");
  assert.equal(await text.locator(".pa-pdiff-text").first().evaluate(e=>getComputedStyle(e).userSelect),"text");
  await newRadio.press("ArrowLeft"); await count(11);
  assert.equal(await oldRadio.getAttribute("aria-checked"),"true");
  await oldRadio.press("ArrowRight"); await count(10);
  await oldRadio.evaluate(b => {
    const start = b.closest("article").querySelector(".pa-pdiff-text");
    window.getSelection().selectAllChildren(start); b.click(); window.getSelection().removeAllRanges();
    b.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,clientX:10}));
    b.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,clientX:14}));
    b.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1}));
  });
  await count(10);
  await text.locator("[data-dir='1']").click();
  assert.match(await text.locator(".pa-pdiff-jump span").innerText(), /2 \/ 2/);
  await page.screenshot({path:"test/shots/pdiff-read.png"});
  // 验证搜索框放大镜不遮挡输入文字，且 700px 中屏下分类标签不拉散
  await page.setViewportSize({ width: 700, height: 844 });
  const uiChecks = await diff.evaluate(el => {
    const svg = el.querySelector(".pa-pdiff-search svg").getBoundingClientRect();
    const inp = el.querySelector(".pa-pdiff-search input").getBoundingClientRect();
    const tabs = [...el.querySelectorAll(".pa-pdiff-tabs button")].map(b => b.getBoundingClientRect());
    const maxGap = Math.max(...tabs.slice(1).map((r, i) => r.left - tabs[i].right));
    return { iconRight: svg.right, inputLeft: inp.left, maxGap };
  });
  assert.ok(uiChecks.iconRight <= uiChecks.inputLeft + 1, JSON.stringify(uiChecks));
  assert.ok(uiChecks.maxGap < 32, JSON.stringify(uiChecks));
  await page.setViewportSize({ width: 390, height: 844 });
  await text.locator("[data-pd=collapse]").click();
  await expand("长文"); await expand("长文"); await expand("长文");
  await row("长文").locator(".pa-pdiff-del").first().waitFor();
  const longRow = row("长文");
  // 长文采用固定高度圆角框内滑动，顶栏固定「旧版 | 新版 ✓」不随滚动消失
  const longBox = await longRow.evaluate(el => {
    const vp = el.querySelector(".pa-pdiff-viewport");
    const head = el.querySelector(".pa-pdiff-tblhead");
    const topBefore = head.getBoundingClientRect().top;
    vp.scrollTop = 240;
    return { h: vp.clientHeight, sh: vp.scrollHeight, st: vp.scrollTop, headDelta: Math.abs(head.getBoundingClientRect().top - topBefore) };
  });
  assert.ok(longBox.h <= 420 && longBox.sh > longBox.h && longBox.st > 0 && longBox.headDelta < 2, JSON.stringify(longBox));
  await longRow.locator("[data-pd=collapse]").click();
  assert.ok(await longRow.evaluate(el => el.getBoundingClientRect().top >= el.closest(".pa-pdiff-scroll").getBoundingClientRect().top - 8));
  await expand("外壳");
  assert.match(await row("外壳").innerText(),/变量『风格』/);
  await row("外壳").locator("[data-version=old]:visible").first().click();
  await action("外壳").click();
  await count(11);
  assert.equal(saved.length,0);
  assert.equal(await page.evaluate(()=>window.__saved || 0),0);
  console.log("✓ 3 正文、选字、键盘、长文框内滚动、搜索/标签防重叠与按行计数");
  await pd("preview").click();
  const preview = page.locator(active+" .pa-pdiff-preview");
  assert.equal(await preview.locator(".pa-pdiff-plan").count(),11);
  assert.equal(await preview.locator(".pa-input").inputValue(),neu+" · 迁移 2");
  assert.ok(await preview.locator("[data-select]").isChecked());
  await preview.locator(".pa-pdiff-plan").filter({hasText:"外壳"}).locator("[data-option=wrap]").check();
  await page.setViewportSize({width:1440,height:900});
  await preview.locator("[data-adjust]").first().click();
  assert.ok(await top().locator(".pa-sheet-pop").isVisible());
  await top().locator(".pa-pick-item").filter({hasText:"预设末尾"}).click();
  await preview.locator(".pa-input").fill(neu);
  await primary();
  assert.match(await preview.locator("[role=alert]").innerText(),/同名/);
  assert.equal(saved.length,0);
  await preview.locator(".pa-input").fill("自定副本");
  fail = true;
  await primary();
  await preview.getByText(/恢复失败/).waitFor();
  fail = false;
  await preview.locator(".pa-btn-primary").evaluate(e => { e.click(); e.click(); });
  await diff.waitFor({state:"hidden"});
  assert.equal(saved.length,2);
  const data = saved[1].preset;
  assert.equal(saved[1].name,"自定副本");
  assert.equal(data.extensions.presetAtelier.stitched.length,3);
  assert.equal(data.extensions.custom.unknown,false);
  assert.equal(data.prompts.find(p => p.identifier==="shape").content,"{{addvar::风格::旧文字}}");
  assert.equal(data.prompt_order[0].order.at(-1).identifier,"m0");
  assert.ok(await page.evaluate(()=>window.SillyTavern.getContext().extensionSettings.preset_allowed_regex.openai.includes("自定副本")));
  assert.equal(await page.evaluate(()=>window.__mock.live.preset_settings_openai),"自定副本");
  await top().getByText("一起缝显示正则？").waitFor();
  await top().getByText("以后再说").click();
  console.log("✓ 4 生成副本、同名保护、失败重试、防重、切换和显示正则");
  await choose(page, ".pa-dst-picker .pa-namebtn",neu);
  await open();
  await head("风格").click();
  const originalNode = await row("选项0").elementHandle();
  await action("选项0").click();
  assert.ok(await originalNode.evaluate(n=>n.isConnected));
  await pd("preview").click();
  await preview.locator("[value=direct]").check();
  await page.evaluate(()=>{ window.__failDirect=true; });
  await primary();
  await preview.getByText("写入模拟失败").waitFor();
  await page.evaluate(()=>{ window.__failDirect=false; });
  await primary();
  await diff.waitFor({state:"hidden"});
  const enabled = () => page.evaluate(n => window.__mock.presets[window.__mock.names.indexOf(n)].prompt_order[0].order[0].enabled,neu);
  assert.ok(await enabled());
  await page.locator('.pa-savebar [data-g="undo"]:visible').click();
  await page.waitForFunction(n => !window.__mock.presets[window.__mock.names.indexOf(n)].prompt_order[0].order[0].enabled,neu);
  await open();
  await head("风格").click();
  await action("选项0").click();
  await pd("preview").click();
  await preview.locator("[value=direct]").check();
  await page.evaluate(n => { window.__mock.presets[window.__mock.names.indexOf(n)].temperature = 0; },neu);
  await primary();
  await preview.getByText(/重新对比核对/).waitFor();
  assert.equal(await page.evaluate(n => window.__mock.presets[window.__mock.names.indexOf(n)].temperature,neu),0);
  await esc();
  await pd("preview").click();
  await preview.locator("[value=direct]").check();
  await page.evaluate(n => {
    delete window.__mock.presets[window.__mock.names.indexOf(n)].temperature;
    window.__mock.presets[window.__mock.names.indexOf(n)].prompts[0].content = "同步外部编辑";
  },neu);
  await primary();
  await preview.getByText(/重新对比核对/).waitFor();
  await esc(); await esc();
  await top().getByText("放弃本次对比更改？").waitFor();
  await top().getByText("放弃",{exact:true}).click();
  console.log("✓ 5 写原版、失败不丢草稿、顶栏撤销与外部冲突");
  await chooseSrcType(page,"file");
  await page.setInputFiles(".pa-src-pick input[type=file]",{
    name:"本地旧版.json", mimeType:"application/json",buffer:Buffer.from(JSON.stringify(await page.evaluate(()=>window.__old)))});
  await page.getByText("本地旧版",{exact:true}).first().waitFor();
  await open();
  await pd("swap").click();
  await diff.getByText("新版 · 本地").waitFor();
  await head("风格").click();
  await action("选项0").click();
  await pd("preview").click();
  assert.ok(await preview.locator("[value=direct]").isDisabled());
  await esc(); await esc();
  await top().getByText("继续对比").click();
  await count(1);
  await pd("undo").click();
  await pd("pick").click();
  await top().locator("[data-file='1']").setInputFiles({ name:"另一份.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({prompts:[{identifier:"e",name:"新的",content:"内容"}]})) });
  await top().getByText("开始对比").click();
  await diff.getByText("另一份").waitFor();
  await esc();
  assert.equal(saved.length,2);
  // 大列表的组合输入与局部更新。直接从旧版差异切到筛选结果，组词中不可刷新。
  await page.evaluate(([a,b]) => {
    const m = window.__mock;
    for (const [name,enabled] of [[a,true],[b,false]]) {
      const prompts = Array.from({length:250},(_,i) => ({identifier:"x"+i,name:"条目"+i,content:i === 237 ? "需要找回的开关" : "正文"+i}));
      prompts.push({identifier:"compare",name:"对照",content:enabled ? "古诗旧句" : "古诗新句"});
      window.SillyTavern.getContext().getPresetManager().getPresetList().preset_names[name] = m.names.length;
      m.names.push(name);
      m.presets.push({prompts,prompt_order:[{character_id:100001,order:prompts.map(x => ({identifier:x.identifier,enabled}))}]});
    }
  }, ["A250","B250"]);
  await chooseSrcType(page,"preset");
  await choose(page,".pa-src-name","A250");
  await choose(page,".pa-dst-picker .pa-namebtn","B250");
  await open();
  const search = diff.locator("[type=search]");
  await search.dispatchEvent("compositionstart");
  await search.fill("需要");
  await page.waitForTimeout(130);
  assert.match(await head("未分组").innerText(), /251 条差异/);
  await search.dispatchEvent("compositionend");
  await diff.getByText("1 条差异",{exact:true}).waitFor();
  await quick();
  await count(1);
  await head("未分组").click();
  assert.equal(await diff.locator(".pa-pdiff-row").count(),1);
  assert.ok(await action("条目237").evaluate(b => b.getAttribute("aria-checked")==="true"));
  await pd("undo").click();
  await esc();
  assert.deepEqual(errors,[]);
  console.log("✓ 6 文件可作任意一侧，互换、切换预设、返回与取消");
} finally { await page.screenshot({path:"test/shots/pdiff-end.png"}); await browser.close(); }
