// 收藏条目核心回归测试：独立快照、去重、跨预设匹配与清理
const assert = require("assert");
const A = require("./core.cjs");

let seq = 0;
const makeId = () => "fav_" + (++seq);

// 1. 添加、跳过系统位置、去重与快照隔离
{
  const p1 = { name: "防抢话CoT", content: "<cot>只描写当前角色视角</cot>", role: "system", injection_position: 1, injection_depth: 2, injection_order: 88, injection_trigger: ["normal"], forbid_overrides: true };
  const p2 = { name: "聊天记录", content: "", marker: true };
  const p3 = { name: "分隔线", content: "   ", role: "system" };
  const r1 = A.addFavoritesToList([], "预设A", [
    { id: "id1", prompt: p1, marker: false },
    { id: "chatHistory", prompt: p2, marker: true },
    { id: "sep1", prompt: p3, marker: false }
  ], makeId);
  assert.equal(r1.added, 2);
  assert.equal(r1.skipped, 0);
  assert.equal(r1.list.length, 2);
  assert.equal(r1.list[0].fromPreset, "预设A");
  assert.equal(r1.list[0].injection_position, 1);
  assert.equal(r1.list[0].injection_depth, 2);
  assert.equal(r1.list[0].forbid_overrides, true);

  // 原条目修改后，已存快照不受影响
  p1.content = "已改写";
  assert.equal(r1.list[0].content, "<cot>只描写当前角色视角</cot>");

  // 重复收藏同源条目应跳过
  const r2 = A.addFavoritesToList(r1.list, "预设A", [{ id: "id1", prompt: p1, marker: false }], makeId);
  assert.equal(r2.added, 0);
  assert.equal(r2.skipped, 1);
  assert.equal(r2.list.length, 2);

  // 跨预设相同正文也识别为已收藏；空白分隔线不按空正文误判其他空条目
  const idx = A.buildFavoriteIndex(r1.list);
  assert.equal(A.isFavoriteEntry(idx, "预设B", "other_id", { name: "防抢话CoT", content: "<cot>只描写当前角色视角</cot>" }), true);
  assert.equal(A.isFavoriteEntry(idx, "预设B", "sep2", { name: "分隔线", content: "   " }), false);
  assert.equal(A.isFavoriteEntry(idx, "预设A", "sep1", { name: "分隔线", content: "   " }), true);
  assert.equal(A.isFavoriteEntry(idx, "预设A", "chatHistory", p2), false);

  // 转为缝合用 prompt 对象保留完整注入参数
  const stitchedPrompt = A.favoriteToPrompt(r1.list[0]);
  assert.equal(stitchedPrompt.name, "防抢话CoT");
  assert.equal(stitchedPrompt.injection_position, 1);
  assert.equal(stitchedPrompt.injection_depth, 2);
  assert.equal(stitchedPrompt.injection_order, 88);
  assert.equal(stitchedPrompt.marker, false);

  // 取消收藏可按源 ID 或跨预设正文移除
  const rm1 = A.removeFavoritesFromList(r1.list, "预设B", [{ id: "other_id", prompt: { name: "防抢话CoT", content: "<cot>只描写当前角色视角</cot>" } }]);
  assert.equal(rm1.removed, 1);
  assert.equal(rm1.list.length, 1);
  assert.equal(rm1.list[0].srcId, "sep1");
}

console.log("✓ 收藏条目 · 独立快照、去重、跨预设识别与空正文隔离");
