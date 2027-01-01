const assert = require("node:assert/strict");
const { Draft, buildPresetDiff, presetDiffState, presetDiffPrepare, presetDiffApply, presetDiffWords, presetDiffRanges, presetDiffShape } = require("./core.cjs");
const p = (identifier, name = identifier, content = name, extra = {}) => ({ identifier, name, content, role: "system", ...extra });
function draft(prompts, off = [], stitched = []) {
  return new Draft("测试", { prompts, prompt_order: [{ character_id: 100001, order: prompts.map(x => ({ identifier: x.identifier, enabled: !off.includes(x.identifier) })) }],
    extensions: { presetAtelier: { stitched }, other: { flag: false, zero: 0, text: "" } } });
}
function check(label, fn) { fn(); console.log("✓ 对比 · " + label); }
check("标识优先，剩余池唯一名称、唯一非空正文，歧义与系统位置隔离", () => {
  const a = draft([p("main"),p("a","甲","一"),p("b"," 甲 ","不同"),p("c","曾用名","二 三"),p("d","重名"),p("e","重名"),p("f","空","")]);
  const b = draft([p("main","系统","被修改"),p("a","乙","不同"),p("z","甲","一"),p("y","现名","二三"),p("x","重名"),p("w","空白","")]);
  let n = 0;
  for (const d of [a,b]) d.withReadIndex = function(fn) { n++; return Draft.prototype.withReadIndex.call(this,fn); };
  const m = buildPresetDiff(a,b);
  assert.equal(n, 2);
  assert.deepEqual(m.rows.slice(0,4).map(r => r.method), [undefined,"id","name","body"]);
  assert.equal(m.rows[0].diff, false);
  assert.deepEqual(m.checks.map(r => r.review), ["对应不唯一","对应不唯一","无缝合记录"]);
  assert.equal(m.rows.filter(r => r.kind === "new").length, 2);
});
check("批量 10 / 待核对 3 → 11 / 0 → 10 / 1，整批撤销、原序搬入与标记", () => {
  const base = Array.from({length:7},(_,i) => p("k"+i));
  const extra = ["m1","m2","m3","u1","u2","u3"].map(x => p(x));
  const a = draft([...base,...extra], ["m2"], [{id:"m1",cot:1},{id:"m2"},{id:"m3"}]), b = draft(base,base.map(x=>x.identifier));
  const initial = JSON.stringify([a,b]);
  const m = buildPresetDiff(a,b), s = presetDiffState();
  const tally = () => [s.changed.size, m.checks.length - s.reviews.size];
  s.quick(m.rows);
  assert.deepEqual(tally(), [10,3]);
  assert.equal(s.undoStack.length,1);
  m.checks.forEach((r,i) => s.decide(r,["ignore","keep","move"][i]));
  assert.deepEqual(tally(), [11,0]);
  s.decide(m.checks[2],"move");
  s.undo();
  assert.deepEqual(tally(), [10,1]);
  const d = presetDiffApply(presetDiffPrepare(b,m.rows,s,new Map()));
  assert.deepEqual(d.order.slice(-3).map(x => [x.identifier,x.enabled]), [["m1",true],["m2",false],["m3",true]]);
  assert.equal(d.preset.extensions.presetAtelier.stitched[0].cot,1);
  assert.equal(JSON.stringify([a,b]), initial);
  s.undo(); s.undo(); s.undo();
  assert.deepEqual(tally(),[0,3]);
});
check("只替换正文，保留角色和注入参数，批量按自身开关，回到初始状态自动去重", () => {
  const a = draft([p("k","标题","旧文")]);
  const target = p("k","新标题","{{addvar::风格::新版}}",{role:"user",injection_position:1,injection_depth:0,injection_order:30,injection_trigger:["normal"],custom:false});
  const b = draft([target],["k"]);
  a.groups.groups.push({id:"g",name:"测试",enabled:false});
  a.groups.prompts.k = {groupId:"g"};
  const m = buildPresetDiff(a,b), r = m.rows[0], s = presetDiffState();
  s.quick([r]);
  assert.equal(s.changed.size,0);
  s.quick([r],{different:true});
  s.body(r,true);
  assert.equal(s.changed.size,1);
  const apply = opts => presetDiffApply(presetDiffPrepare(b,[r],s,opts)).toPreset();
  const raw = apply(new Map());
  assert.deepEqual(raw.prompts[0],{...target,content:"旧文"});
  assert.deepEqual(raw.extensions.other,b.preset.extensions.other);
  assert.equal(raw.prompt_order[0].order[0].enabled,true);
  assert.equal(presetDiffShape(r).target.varName,"风格");
  assert.equal(apply(new Map([[0,{wrap:true}]])).prompts[0].content,"{{addvar::风格::旧文}}");
  s.body(r,false); s.toggle(r,false);
  assert.equal(s.changed.size,0);
});
check("疑似合并不覆盖，缺少可靠位置不自动搬入，系统位置允许作锚点", () => {
  const a = draft([p("x","独有","没有落点"),p("chatHistory"),p("y","后面"),p("q","拆分","一段文字")],[],[{id:"x"},{id:"y"}]);
  const b = draft([p("chatHistory"),p("r","合成","一段文字和其他内容")]);
  const m = buildPresetDiff(a,b);
  assert.equal(m.rows[3].review,"疑似合并");
  assert.deepEqual(m.rows[2].anchor,{at:"row",id:"chatHistory"});
  const none = buildPresetDiff(a,draft([p("r","新版")]));
  assert.equal(none.rows[0].review,"位置不明");
  const s = presetDiffState();
  s.quick(none.rows);
  assert.equal(s.moves.size,0);
});
check("换行、重复段、长段与中文差异均可还原原文", () => {
  const finish = it => { for (;;) { const v = it.next(); if (v.done) return v.value; } };
  const a = ["","首","重复","旧","重复","尾",""], b = ["首","重复","新","重复","尾",""];
  const spans = finish(presetDiffRanges(a,b));
  assert.deepEqual(spans.flatMap(r => a.slice(r.i,r.x)),a);
  assert.deepEqual(spans.flatMap(r => b.slice(r.j,r.y)),b);
  for (const [x,y] of [["甲旧文和旧段\n","甲新文和新段\n"],["💡 <i>旧</i>","💡 <b>新</b>"],["长".repeat(4001),"短"]]) {
    const out = finish(presetDiffWords(x,y));
    assert.equal(out.map(v=>v[1]).join(""),x);
    assert.equal(out.map(v=>v[2]).join(""),y);
    if (x.length>4000) assert.equal(out.length,1);
  }
});
check("空分组和预设首尾定位，位置与预览选项也可单步撤销", () => {
  const a = draft([p("x"), p("m"), p("y")],[],[{id:"m"}]), b = draft([p("x"),p("y")]);
  for (const d of [a,b]) d.groups.groups.push({id:"g",name:"空组",anchor:"x"});
  a.groups.prompts.m = {groupId:"g"};
  const m = buildPresetDiff(a,b), r=m.rows[1], s=presetDiffState();
  s.place(r,{at:"end"},false);
  s.quick(m.rows);
  const output = () => presetDiffApply(presetDiffPrepare(b,m.rows,s));
  assert.equal(output().order.at(-1).identifier,"m");
  s.place(r,{at:"gstart",gid:"g"});
  assert.equal(output().groupOf("m"),"g");
  s.option(r,"hook",false); s.undo();
  assert.equal(s.options.size,0);
  s.place(r,{at:"top"});
  assert.equal(output().order[0].identifier,"m");
  s.undo(); s.undo();
  assert.equal(output().order.at(-1).identifier,"m");
  s.undo();
  assert.equal(s.changed.size,0);
});
check("疑似合并支持去宏非通用标签、3-gram 重合率与单步仅改候选开关", () => {
  const a = draft([
    p("m_tag", "动机检查", "{{getvar::x}}<motivation>每次行动前检查角色动机与立场，避免无故顺从。</motivation>"),
    p("m_gram", "叙事节奏", "当角色进入陌生场景时先描写光线温度与气味，再通过微动作与停顿推进对白，不要直接总结情绪或心理活动。"),
  ]);
  const b = draft([
    p("n_tag", "行动逻辑", "<motivation>每次行动前检查角色动机与立场，严禁无故顺从。</motivation>\n补充因果推演规则。"),
    p("n_gram", "场景与节奏总规", "当角色进入陌生场景时先描写光线温度与气味，再通过微动作与停顿推进对白，禁止直接总结情绪或心理活动；对话之间留出呼吸停顿。"),
  ], ["n_tag"]);
  const m = buildPresetDiff(a, b);
  assert.equal(m.rows[0].review, "疑似合并");
  assert.equal(m.rows[0].candidates[0].id, "n_tag");
  assert.equal(m.rows[1].review, "疑似合并");
  assert.equal(m.rows[1].candidates[0].id, "n_gram");
  const s = presetDiffState();
  const target = m.rows[0].targets[0];
  s.decideToggleTarget(m.rows[0], target, true);
  assert.equal(s.reviews.get(m.rows[0].id), "toggle");
  assert.equal(s.switches.get(target.id), true);
  assert.equal(s.changed.size, 1);
  // 核对页内「撤销决定」同步还原候选开关
  s.decide(m.rows[0], undefined);
  assert.equal(s.reviews.has(m.rows[0].id), false);
  assert.equal(s.switches.has(target.id), false);
  assert.equal(s.changed.size, 0);
  // 顶栏单步撤销也可完整还原
  s.decideToggleTarget(m.rows[0], target, true);
  s.undo();
  assert.equal(s.reviews.has(m.rows[0].id), false);
  assert.equal(s.switches.has(target.id), false);
});

