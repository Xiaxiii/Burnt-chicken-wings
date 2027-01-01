// 缝合 → 搬到新版。文件用 Draft 引用表示，已安装预设用名称表示，同名文件也可独立比较。
async function pickVersions(old, neu, files, readSourceFile) {
  const choices = [old, neu], names = listPresets();
  const body = el(`<div class="pa-form pa-verpick">${["旧版", "新版"].map((label, i) => `
    ${i ? '<button class="pa-btn pa-verswap" data-swap>⇄ 互换</button>' : ""}
    <label class="pa-field"><span>${label}</span><select class="pa-select" data-side="${i}"></select></label>
    <label class="pa-link pa-file">选择本地预设 JSON<input type="file" accept=".json,application/json" data-file="${i}" hidden></label>`).join("")}</div>`);
  const paint = () => {
    const all = [...names, ...files];
    body.querySelectorAll("select").forEach((s, i) => {
      s.innerHTML = '<option value="">请选择预设</option>' + all.map((v, j) =>
        `<option value="${j}" ${v === choices[i] ? "selected" : ""}>${esc(typeof v === "string" ? v : "本地 · " + v.name)}</option>`).join("");
      s.onchange = () => { choices[i] = all[s.value]; };
    });
  };
  body.querySelector("[data-swap]").onclick = () => { choices.reverse(); paint(); };
  body.addEventListener("change", async e => {
    const f = e.target.files?.[0];
    if (!f) return;
    e.target.value = "";
    try {
      const data = JSON.parse((await f.text()).replace(/^\uFEFF/, ""));
      const got = readSourceFile(f.name.replace(/\.json$/i, ""), data);
      if (got.fileKind !== "preset") throw new Error("请选择聊天补全预设");
      if (!body.isConnected) return;
      files.push(got.fileDraft);
      choices[e.target.dataset.file] = got.fileDraft;
      paint();
    } catch (err) { toast("无法读取文件：" + err.message, "error"); }
  });
  paint();
  return sheet({ title: "搬到新版", place: "center", body, noFocus: true, actions: [
    { label: "取消", value: null }, { label: "开始对比", kind: "primary", validate: () => {
      if (choices.every(Boolean) && choices[0] !== choices[1]) return true;
      toast("请选择两个不同的预设");
      return false;
    }, value: () => choices.slice() }
  ] });
}

// 常规保存签名只覆盖条目和扩展。对比期间若预设文件的温度等参数有变，也不能用初始快照盖回去。
function presetDiffParams(preset) {
  const { prompts, prompt_order, extensions, ...params } = preset;
  return JSON.stringify(params);
}

function presetDiffSnapshot(value) {
  const installed = typeof value === "string";
  const current = installed ? drafts.get(value) : value;
  const live = installed ? presetView(value) : null;
  const liveSig = live && presetSig(live), params = live && presetDiffParams(live);
  const stale = installed && current && !current.dirty &&
    (current.savedSig !== liveSig || presetDiffParams(current.preset) !== params);
  const original = stale ? null : current;
  // getDraft 可能恢复未保存的草稿并启动自动保存。浏览时绝不创建全局草稿。
  const d = new Draft(installed ? value : value.name, original?.preset || live);
  if (original) d.groups = clone(original.groups);
  if (installed) {
    attachCotManual(d);
    d.keepEntryGrouping = !!settings().mirrorIgnore?.[value];
    d.ticket = { original: current, rev: current?.rev || 0, liveSig, params, stale };
    d.rev = original?.rev || 0;
    d.installed = true;
  }
  return d;
}

function presetDiffPosition(d, m) {
  if (!m) return "请选择位置";
  if (m.at === "end") return "预设末尾";
  if (m.at === "top") return "预设开头";
  if (m.at === "gend") return `「${d.group(m.gid)?.name}」组内末尾`;
  if (m.at === "before") return `「${d.prompt(m.id)?.name || m.id}」之前`;
  return placeText(d, m);
}

async function pickDiffPosition(d, model, r, current, anchor) {
  const equal = m => current && m && current.at === m.at && current.id === m.id && current.gid === m.gid;
  const group = (label, at) => ({ label, value: { at, gid: r.gid }, disabled: !r.gid, sub: !r.gid ? "新版无对应分组" : model.neu.groups.get(r.gid)?.name });
  const items = [
    ...(r.anchor ? [{ label: presetDiffPosition(d, r.anchor), value: r.anchor, sub: "按旧版位置推断" }] : []),
    group("组内开头", "gstart"), group("组内末尾", "gend"),
    { label: "预设开头", value: { at: "top" } }, { label: "预设末尾", value: { at: "end" } },
    { label: "从新版列表点选任意条目之后…", value: "choose", disabled: !model.neu.entries.length }
  ];
  const marked = items.find(it => equal(it.value));
  if (marked) marked.current = true;
  else if (current) { items[items.length - 1].current = true; items[items.length - 1].sub = presetDiffPosition(d, current); }
  const pick = await pickBox("搬入位置", items, { anchor, mobileSheet: true });
  if (pick !== "choose") return pick;
  const choice = await pickBox("放在哪一条之后", model.neu.entries.map(e => ({
    label: e.name, sub: model.neu.groups.get(e.gid)?.name || "未分组",
    current: equal({ at: "row", id: e.id }), value: { at: "row", id: e.id }
  })), { anchor, mobileSheet: true });
  return choice;
}

// 先放纯文本，标注完成后仍使用同一行和单选条。任务只属于当前快照和当前展开项。
function presetDiffReader(rev) {
  const tasks = new Map(), cache = new Map();
  let serial = 0;
  function cancel(id) {
    serial++;
    clearTimeout(tasks.get(id)?.timer);
    tasks.delete(id);
  }
  function clear(close = false) {
    for (const id of tasks.keys()) cancel(id);
    if (close) cache.clear();
  }
  function render(box, r) {
    cancel(r.id);
    const key = rev + ":" + r.id;
    const text = (content, cls = "") => `<div class="pa-pdiff-text ${cls}">${content}</div>`;
    const a = r.a?.content, b = r.b?.content;
    const pair = (left, right) => `<div class="pa-pdiff-pair"><div><small>旧版</small>${text(left)}</div><div><small>新版</small>${text(right)}</div></div>`;
    if (!r.body) {
      box.innerHTML = `<small>${r.a && r.b ? "两版相同" : r.a ? "旧版" : "新版"}</small>${text(esc(a ?? b))}`;
      return;
    }
    const jump = box.parentElement.querySelector(".pa-pdiff-jump");
    const task = { seq: ++serial };
    tasks.set(r.id, task);
    const left = a.split("\n"), right = b.split("\n");
    const short = a.length + b.length <= 3000;
    if (!short) box.innerHTML = pair(left.map(esc).join("\n"), right.map(esc).join("\n"));
    function* markup() {
      const ranges = yield* presetDiffRanges(left, right);
      const html = [];
      let spot = 0;
      const span = (s, side, n) => s ? `<span class="pa-pdiff-${side}" data-spot="${n}">${esc(s)}</span>` : "";
      for (const { same, i, j, x, y } of ranges) {
        if (same) {
          const content = esc(left.slice(i, x).join("\n"));
          html.push(`<div class="pa-pdiff-same"><small>两版相同</small>${text(content)}${text(content, "pa-pdiff-repeat")}</div>`);
        } else {
          let adjacent = false;
          for (let k = 0; k < Math.max(x - i, y - j); k++) {
            const l = i + k < x ? left[i + k] : "", h = j + k < y ? right[j + k] : "";
            const words = yield* presetDiffWords(l, h);
            const one = [], two = [];
            for (const [equal, v, w] of words) {
              if (equal) { one.push(esc(v)); two.push(esc(w)); }
              else {
                if (!adjacent) spot++;
                one.push(span(v, "del", spot));
                two.push(span(w, "ins", spot));
              }
              adjacent = !equal;
              if (!(one.length % 64)) yield;
            }
            html.push(pair(one.join(""), two.join("")));
            yield;
          }
        }
        yield;
      }
      return { html, spot };
    }
    // 分段构造离屏节点，长文不会在最后一帧一次性解析整篇标注。
    const work = markup(), fragment = document.createDocumentFragment();
    let result = cache.get(key), indexInHtml = 0, size = 0;
    function run() {
      if (tasks.get(r.id)?.seq !== task.seq || !box.isConnected) return;
      const start = performance.now();
      const resume = () => { task.timer = setTimeout(run, 0); };
      while (!result) {
        const step = work.next();
        if (step.done) result = step.value;
        if (!short && performance.now() - start >= 5) return resume();
      }
      while (indexInHtml < result.html.length) {
        const part = result.html[indexInHtml++];
        size += part.length;
        fragment.append(el(part));
        if (!short && performance.now() - start >= 5) return resume();
      }
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.containsNode(box, true)) {
        task.timer = setTimeout(run, 120);
        return;
      }
      if (size <= 512000 && !cache.has(key)) {
        if (cache.size >= 16) cache.delete(cache.keys().next().value);
        cache.set(key, result);
      }
      tasks.delete(r.id);
      box.replaceChildren(fragment);
      jump.hidden = result.spot < 2;
      let index = 1;
      const count = jump.querySelector("span");
      const update = () => { count.textContent = index + " / " + result.spot; };
      update();
      jump.onclick = e => {
        const button = e.target.closest("[data-dir]");
        if (!button) return;
        index = (index - 1 + Number(button.dataset.dir) + result.spot) % result.spot + 1;
        update();
        scrollToView(box.querySelector(`[data-spot="${index}"]`));
      };
    }
    if (short) run();
    else task.timer = setTimeout(run, 0);
  }
  return { render, cancel, clear, pending: id => tasks.has(id) };
}

async function openPresetDiff({ oldDraft, newDraft: baseNewDraft, pick }) {
  const model = buildPresetDiff(oldDraft, baseNewDraft), state = presetDiffState();
  const reader = presetDiffReader(oldDraft.rev + ":" + baseNewDraft.rev);
  const groups = model.groups, nodes = new Map(), heads = new Map(), open = new Set();
  const filter = { tab: "all", group: "", only: false, q: "" };
  const tabs = [["all", "全部差异"], ["toggle", "开关"], ["body", "正文"], ["old", "旧版独有"], ["new", "新增"]];
  const { options, positions } = state;
  const ver = (label, d) => `<span><small>${label}${d.installed ? "" : " · 本地"}</small><b>${esc(d.name)}</b></span>`;
  const root = el(`<div class="pa-pdiff">
    <div class="pa-pdiff-top">
      <button data-pd="back">‹ 返回</button>
      <button data-pd="pick" title="切换预设" aria-label="切换预设，旧版 ${esc(oldDraft.name)}，新版 ${esc(baseNewDraft.name)}">${ver("旧版", oldDraft)}${ver("新版", baseNewDraft)}</button>
      <button data-pd="swap">⇄ 互换</button>
      <button data-pd="undo" disabled>撤销</button>
    </div>
    <div class="pa-pdiff-tools">
      <div class="pa-pdiff-tabs">${tabs.map(([key, label]) => `<button data-tab="${key}">${label}</button>`).join("")}</div>
      <div class="pa-pdiff-filter"><button data-pd="group">分组 ▾</button>
        <label><input type="checkbox" data-only>仅看旧版已开</label>
        <button data-pd="checks" class="pa-pdiff-short"></button>
        <input type="search" class="pa-input" placeholder="名称或正文搜索" aria-label="名称或正文搜索">
      </div>
    </div>
    <div class="pa-pdiff-scroll">
      <button class="pa-pdiff-notice" data-pd="checks"></button>
      <div class="pa-pdiff-list"></div>
    </div>
    <div class="pa-pdiff-foot">
      <button class="pa-btn" data-pd="quick">快速迁移</button>
      <span aria-live="polite"></span>
      <button class="pa-btn pa-btn-primary" data-pd="preview" disabled>预览更改</button>
    </div></div>`);
  const $pd = sel => root.querySelector(sel);
  const list = $pd(".pa-pdiff-list"), scroll = $pd(".pa-pdiff-scroll"), search = $pd("[type=search]");
  let mask, timer, composing = false, hits = [], leaving = false;
  const pending = () => model.checks.filter(r => !state.reviews.has(r.id));
  const onOff = on => on ? "开" : "关";
  const locked = r => r.related?.some(x => !state.reviews.has(x.id));
  const entryLabel = r => [r.rename && "原名 " + r.a.name, r.toggle && "开关", r.body && "正文", r.review || (r.kind === "old" && "有缝合记录"), r.kind === "new" && "新增", r.related && "疑似合并"].filter(Boolean).join(" · ");
  const askDiscard = () => !(state.changed.size || state.reviews.size) ||
    confirmBox("放弃本次对比更改？", "本次选择和核对记录会一起清空。", "放弃", true, "继续对比");
  function summary() {
    const todo = pending(), types = new Map();
    for (const r of todo) types.set(r.review, (types.get(r.review) || 0) + 1);
    const banner = $pd(".pa-pdiff-notice");
    banner.hidden = !todo.length;
    if (banner.dataset.count !== String(todo.length)) {
      banner.dataset.count = todo.length;
      banner.innerHTML = `<b>待核对 ${todo.length} 条</b>　<span>${[...types].map(([k, n]) => k + " " + n).join(" · ")}</span>　<span>查看 ›</span>`;
    }
    const short = $pd(".pa-pdiff-short");
    short.hidden = !model.checks.length;
    short.classList.toggle("is-done", !todo.length);
    short.textContent = todo.length ? "待核对 " + todo.length : "查看已处理";
    $pd(".pa-pdiff-foot span").textContent = `已改 ${state.changed.size} 条`;
    $pd("[data-pd=undo]").disabled = !state.undoStack.length;
    $pd("[data-pd=preview]").disabled = !state.changed.size;
    $pd("[data-pd=quick]").disabled = !hits.length;
  }
  function patchRow(r) {
    const node = nodes.get(r.id);
    if (!node) return;
    node.classList.toggle("is-edited", state.changed.has(r.id));
    const end = node.querySelector("[data-pd=action]"), moved = state.moves.get(r.id);
    if (r.b) {
      const on = state.switches.get(r.id) ?? r.b.on;
      end.setAttribute("aria-checked", String(on));
      end.setAttribute("aria-label", r.name + " 新版开关");
      end.title = "新版 · " + onOff(on);
    } else {
      end.textContent = moved ? "撤销" : r.review ? "核对" : "搬入";
      end.classList.toggle("is-moved", !!moved);
    }
    const position = node.querySelector("[data-pos]");
    if (position) position.textContent = presetDiffPosition(baseNewDraft, moved || positions.get(r.id) || r.anchor);
    for (const radio of node.querySelectorAll("[role=radio]")) {
      const selected = state.bodies.has(r.id) === (radio.dataset.version === "old");
      radio.setAttribute("aria-checked", String(selected));
      radio.tabIndex = selected ? 0 : -1;
      radio.querySelector("i").textContent = selected ? "✓" : "";
      radio.disabled = radio.dataset.version === "old" && !!locked(r);
    }
  }
  function count(g) {
    const h = heads.get(g);
    if (!h) return;
    const n = g.rows.filter(r => state.changed.has(r.id)).length;
    h.querySelector("small").textContent = h.dataset.count + " 条差异" + (n ? " · 已改 " + n : "");
  }
  function patch(ids) {
    const touched = new Set();
    for (const id of ids) {
      const r = model.rows[id];
      patchRow(r);
      touched.add(r.group);
      if (r.review) for (const x of r.targets || []) patchRow(x);
    }
    touched.forEach(count);
    summary();
  }
  function item(r) {
    if (r.kind === "marker") return `<div class="pa-pdiff-marker">${esc(r.name)} · 系统位置</div>`;
    return `<article class="pa-pdiff-row" data-r="${r.id}"><div class="pa-pdiff-line">
      <button data-pd="expand" aria-expanded="false">${ICON.caret}<span><b>${esc(r.name)}</b><small>${esc(entryLabel(r))}</small></span></button>
      <span class="pa-pdiff-status">${!r.a ? "新增" : (r.b ? "旧版" : "仅旧版") + " · " + onOff(r.a.on)}</span>
      <button data-pd="action" ${r.b ? 'role="switch"' : ""}></button></div></article>`;
  }
  function fold(g, header, rows) {
    const expanded = open.has(g.key);
    header.setAttribute("aria-expanded", String(expanded));
    if (!expanded) {
      for (const r of rows) { reader.cancel(r.id); nodes.delete(r.id); }
      header.nextElementSibling?.remove();
      return;
    }
    const container = el(`<div>${rows.map(item).join("")}</div>`);
    header.after(container);
    for (const node of container.querySelectorAll("[data-r]")) {
      const id = Number(node.dataset.r);
      nodes.set(id, node);
      patchRow(model.rows[id]);
    }
  }
  function filterList() {
    reader.clear();
    nodes.clear();
    heads.clear();
    hits = [];
    const visible = [], q = filter.q.toLowerCase().trim();
    for (const g of groups) {
      if (filter.group && g.key !== filter.group) continue;
      const rows = g.rows.filter(r => r.diff && (!filter.only || r.a?.on) &&
        (filter.tab === "all" || r.kind === filter.tab || r[filter.tab] === true) &&
        (!q || [r.a, r.b].some(e => e && (e.name.toLowerCase().includes(q) || e.content.toLowerCase().includes(q)))));
      if (!rows.length) continue;
      hits.push(...rows);
      visible.push({ g, rows });
    }
    for (const tab of root.querySelectorAll("[data-tab]")) tab.setAttribute("aria-pressed", String(tab.dataset.tab === filter.tab));
    list.innerHTML = visible.map(({ g, rows }, i) =>
      `<section class="pa-pdiff-group"><button class="pa-pdiff-head" data-section="${i}" data-count="${rows.length}">${ICON.caret}<b>${esc(g.name)}</b><small></small></button></section>`
    ).join("") || '<p class="pa-hint">没有符合条件的差异</p>';
    for (const h of list.querySelectorAll("[data-section]")) {
      const { g, rows } = visible[h.dataset.section];
      const shown = !q && !filter.only && filter.tab === "all" ? g.rows : rows;
      heads.set(g, h);
      count(g);
      h.onclick = () => {
        if (open.has(g.key)) open.delete(g.key);
        else open.add(g.key);
        fold(g, h, shown);
      };
      fold(g, h, shown);
    }
    scroll.scrollTop = 0;
    summary();
  }
  function expand(node, r, trigger) {
    const detail = node.querySelector(".pa-pdiff-detail");
    if (detail) {
      const above = trigger.getBoundingClientRect().top < scroll.getBoundingClientRect().top;
      reader.cancel(r.id);
      detail.remove();
      trigger.setAttribute("aria-expanded", "false");
      if (above) scrollToView(trigger, "start");
      return;
    }
    const shape = r.body && presetDiffShape(r);
    const radio = (version, label) => `<button role="radio" data-version="${version}">${label}<i aria-hidden="true"></i></button>`;
    const box = el(`<div class="pa-pdiff-detail">
      ${r.kind === "old" ? `<div class="pa-pdiff-place">${r.a.record ? "有缝合记录" : "无缝合记录"} · 搬入后沿用旧版开关 · 位置：<span data-pos></span>
        <button data-pd="position">更改</button></div>` : ""}
      ${r.body ? `<div class="pa-pdiff-sticky"><div class="pa-pdiff-choice"><div role="radiogroup" aria-label="采用哪版正文">${radio("old", "旧版")}${radio("new", "新版")}</div><button data-pd="collapse">收起</button></div>
        <div class="pa-pdiff-jump" hidden><button data-dir="-1">上一处</button><span></span><button data-dir="1">下一处</button></div></div>` : ""}
      ${shape ? `<p class="pa-pdiff-warning">新版改用了变量『${esc(shape.target.varName)}』包裹，直接用旧版正文可能无法发送；可在预览中套用新版写法</p>` : ""}
      ${r.related ? '<button class="pa-link" data-pd="checks">先核对疑似合并的条目 ›</button>' : ""}
      <div class="pa-pdiff-content"></div>
    </div>`);
    trigger.setAttribute("aria-expanded", "true");
    node.append(box);
    patchRow(r);
    reader.render(box.querySelector(".pa-pdiff-content"), r);
  }
  async function quick() {
    if (composing) return;
    if (filter.q !== search.value) { filter.q = search.value; filterList(); }
    const rows = hits.filter(r => !r.review && !r.related);
    const n = rows.filter(r => r.toggle && !r.body).length;
    const m = rows.filter(r => r.kind === "old" && r.a.record && r.anchor && !state.moves.has(r.id)).length;
    const k = rows.filter(r => r.toggle && r.body).length;
    const check = (key, label, num, selected) => `<label><input type="checkbox" name="${key}" ${selected && num ? "checked" : ""} ${num ? "" : "disabled"}>${label} · ${num} 条</label>`;
    const body = el(`<div class="pa-pdiff-form">
      ${check("same", "正文一致，恢复旧版开关", n, true)}
      ${check("moved", "搬入有记录且位置明确的条目", m, true)}
      ${check("different", "正文已改，只恢复开关，保留新版正文", k, false)}
      <p class="pa-hint">仅处理当前筛选结果，包含折叠分组。跳过 ${hits.filter(r => r.review && !state.reviews.has(r.id)).length} 条待核对。</p>
    </div>`);
    if (await sheet({ title: "快速迁移", body, place: "center", actions: [
      { label: "取消", value: null }, { label: "应用到草稿", kind: "primary", value: true }
    ] })) patch(state.quick(rows, Object.fromEntries([...body.querySelectorAll("input")].map(v => [v.name, v.checked]))));
  }
  async function position(r, trigger, moving = false) {
    const current = state.moves.get(r.id) || positions.get(r.id) || r.anchor;
    const result = await pickDiffPosition(baseNewDraft, model, r, current, trigger);
    if (!result) return false;
    if (moving || !current || ["at", "id", "gid"].some(k => current[k] !== result[k])) patch(state.place(r, result, moving));
    return true;
  }
  async function decide(r, decision, trigger) {
    const marker = positions.get(r.id) || r.anchor;
    if (decision === "move" && !marker) return position(r, trigger, true);
    patch(state.decide(r, decision, marker));
    return true;
  }
  async function checks(start) {
    const body = el(`<div class="pa-pdiff-review">
      <section><h3></h3><div data-todo></div></section>
      <section><h3></h3><div data-done></div></section>
    </div>`);
    const todo = body.querySelector("[data-todo]"), done = body.querySelector("[data-done]");
    const labels = { keep: "保留新版", ignore: "忽略", move: "搬入" };
    const rows = new Map();
    function totals() {
      for (const [list, label] of [[todo, "待核对"], [done, "已处理"]]) {
        list.parentElement.hidden = !list.childElementCount;
        list.previousElementSibling.textContent = label + " " + list.childElementCount + " 条";
      }
    }
    function place(r) {
      const decision = state.reviews.get(r.id);
      const row = rows.get(r.id);
      row.querySelector("small").textContent = labels[decision] || r.review;
      (decision ? done : todo).append(row);
    }
    for (const r of model.checks) {
      rows.set(r.id, el(`<div data-review="${r.id}"><button class="pa-pdiff-head" data-review-act="read" aria-expanded="false">${ICON.caret}<b>${esc(r.name)}</b><small></small></button></div>`));
      place(r);
    }
    totals();
    let current = null;
    function show(r) {
      if (current) {
        rows.get(current.id).querySelector("button").setAttribute("aria-expanded", "false");
        rows.get(current.id).querySelector(".pa-pdiff-explain")?.remove();
      }
      current = r;
      if (!r) return;
      const row = rows.get(r.id), button = row.querySelector("button");
      button.setAttribute("aria-expanded", "true");
      row.append(el(`<div class="pa-pdiff-explain"><b>${r.review} · 旧版</b><div class="pa-pdiff-text">${esc(r.a.content)}</div>
        ${(r.candidates || []).map(e => `<b>新版 · ${esc(e.name)}</b><div class="pa-pdiff-text">${esc(e.content)}</div>`).join("")}
        <p class="pa-hint">搬入会保留新版的全部条目，另加这一条。</p>
        <div class="pa-pdiff-decisions">${state.reviews.has(r.id) ? '<button class="pa-btn" data-review-act="undo">撤销决定</button>' :
          Object.entries(labels).map(([k, v]) => `<button class="pa-btn" data-review-act="${k}">${v}</button>`).join("")}</div></div>`));
      scrollToView(button, "start");
    }
    body.onclick = async e => {
      const btn = e.target.closest("[data-review-act]");
      if (!btn) return;
      const r = model.rows[btn.closest("[data-review]").dataset.review];
      const action = btn.dataset.reviewAct;
      if (action === "read") return show(current === r ? null : r);
      if (!await decide(r, action === "undo" ? undefined : action, btn)) return;
      show(null);
      place(r);
      totals();
      (todo.querySelector("button") || rows.get(r.id).querySelector("button")).focus({ preventScroll: true });
    };
    await sheet({ title: "核对条目", body, cls: "pa-pdiff-review-sheet", wide: true, noFocus: true,
      onMount: () => show(start), actions: [{ label: "返回对比", value: true }] });
  }

  let drag = null;
  root.addEventListener("pointerdown", e => {
    const btn = e.target.closest("[data-version]");
    drag = btn ? { btn, x: e.clientX, y: e.clientY, blocked: !window.getSelection()?.isCollapsed } : null;
  }, true);
  root.addEventListener("pointermove", e => {
    if (drag && (e.clientX !== drag.x || e.clientY !== drag.y)) drag.blocked = true;
  }, { passive: true });
  root.addEventListener("pointercancel", () => { drag = null; });
  function chooseBody(btn) {
    const r = model.rows[btn.closest("[data-r]").dataset.r];
    const old = btn.dataset.version === "old";
    if (btn.disabled || old === state.bodies.has(r.id)) return;
    const content = btn.closest(".pa-pdiff-detail").querySelector(".pa-pdiff-content");
    const running = reader.pending(r.id);
    patch(state.body(r, old));
    if (running) reader.render(content, r);
  }
  root.addEventListener("keydown", e => {
    const btn = e.target.closest("[data-version]");
    if (!btn || !["ArrowLeft", "ArrowRight", "Enter", " "].includes(e.key)) return;
    e.preventDefault();
    const next = e.key.startsWith("Arrow") ? btn.parentElement.querySelector(`[data-version="${e.key === "ArrowLeft" ? "old" : "new"}"]`) : btn;
    chooseBody(next);
    next.focus({ preventScroll: true });
  });
  function scheduleSearch() {
    clearTimeout(timer);
    if (composing) return;
    const run = () => {
      if (filter.q === search.value) return;
      filter.q = search.value;
      filterList();
    };
    if (model.rows.length > 200) timer = setTimeout(run, 80);
    else run();
  }
  search.addEventListener("compositionstart", () => { composing = true; clearTimeout(timer); });
  search.addEventListener("compositionend", () => { composing = false; scheduleSearch(); });
  search.addEventListener("input", scheduleSearch);
  $pd("[data-only]").onchange = e => { filter.only = e.target.checked; filterList(); };
  root.onclick = async e => {
    const btn = e.target.closest("button");
    if (!btn || btn.disabled || leaving) return;
    const act = btn.dataset.pd;
    const node = btn.closest("[data-r]"), r = node && model.rows[node.dataset.r];
    if (btn.dataset.version) {
      if (!window.getSelection()?.isCollapsed || (e.detail && (drag?.btn !== btn || drag.blocked))) return;
      return chooseBody(btn);
    }
    if (btn.dataset.tab) { filter.tab = btn.dataset.tab; return filterList(); }
    if (act === "expand") return expand(node, r, btn);
    if (act === "collapse") {
      const trigger = node.querySelector("[data-pd=expand]");
      expand(node, r, trigger);
      trigger.focus({ preventScroll: true });
      return;
    }
    if (act === "action") {
      if (r.b) patch(state.toggle(r, !(state.switches.get(r.id) ?? r.b.on)));
      else if (state.moves.has(r.id)) await decide(r, undefined, btn);
      else if (r.review) await checks(r);
      else await decide(r, "move", btn);
      return;
    }
    if (act === "position") return position(r, btn);
    if (act === "undo") return patch(state.undo());
    if (act === "group") {
      const items = [{ key: "", name: "全部分组" }, ...groups.filter(g => g.rows.some(x => x.diff))];
      const key = await pickBox("分组", items.map(g => ({ label: g.name, value: g.key, current: g.key === filter.group })), { anchor: btn, mobileSheet: true });
      if (key == null) return;
      filter.group = key;
      btn.textContent = (key ? items.find(g => g.key === key).name : "分组") + " ▾";
      return filterList();
    }
    if (act === "quick") return quick();
    if (act === "checks") return checks(r?.related?.[0]);
    if (act === "preview") {
      try {
        const result = await presetDiffPreview({ oldDraft, baseNewDraft, model, state, options, position, checks, pending });
        if (result) mask._close(result);
        else summary();
      } catch (err) { toast("预览失败：" + err.message, "error"); }
    }
    if (act === "back") return mask.querySelector(".pa-sheet-x").click();
    if (act === "swap" || act === "pick") {
      leaving = true;
      try {
        const result = act === "pick" ? await pick() : "swap";
        if (result && await askDiscard()) mask._close(result);
      } finally { leaving = false; }
    }
  };
  return sheet({ title: "搬到新版", body: root, cls: "pa-sheet-pdiff", fixed: true, noFocus: true, actions: [],
    beforeDismiss: () => !leaving && askDiscard(), onMount(w) {
      mask = w;
      w.classList.add("pa-pdiff-mask");
      rootEl.classList.add("pa-pdiff-open");
      w.addEventListener("pa-closed", () => {
        clearTimeout(timer);
        reader.clear(true);
        nodes.clear();
        heads.clear();
        rootEl.classList.remove("pa-pdiff-open");
      }, { once: true });
      filterList();
    } });
}

async function writePresetDiff(base, data, copy, switchTo) {
  if (copy !== null) {
    // 宿主会清理非法文件名并截断过长名字。避免改名后意外写到同名预设。
    if (!copy || /[\\/:*?"<>|\x00-\x1f\x80-\x9f]|[. ]$/.test(copy) ||
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])($|\.)/i.test(copy) || new TextEncoder().encode(copy).length > 250)
      throw new Error("请输入有效的副本名称，避免特殊符号或过长的名称");
    if (listPresets().some(n => n.toLowerCase() === copy.toLowerCase()) || ["gui", "__proto__", "constructor", "prototype"].includes(copy))
      throw new Error("已有同名预设，请换一个副本名称");
    const allowed = base.installed && presetRegexActivationInfo(base.name).allowed;
    const real = await restorePresetFile(copy, data);
    // 文件已保存。后续切换失败也不能让用户再次提交相同副本。
    try {
      if (allowed) allowPresetRegex(real);
      if (switchTo) { await selectPreset(real); setFocusPreset(real); }
    } catch (err) { toast("副本已保存，请手动核对正则许可和当前预设：" + err.message, "warning"); }
    return real;
  }
  const name = base.name;
  const conflict = () => new Error("新版已在别处更改，请返回并重新对比核对");
  const ticket = base.ticket;
  function changedExternally() {
    const live = presetView(name);
    return presetSig(live) !== ticket.liveSig || presetDiffParams(live) !== ticket.params;
  }
  if (!ticket || (ticket.original && (drafts.get(name) !== ticket.original || ticket.original.rev !== ticket.rev)) ||
      changedExternally()) throw conflict();
  const d = getDraft(name, { fresh: !!ticket.stale });
  if (ticket.stale) Object.assign(ticket, { original: d, rev: d.rev, stale: false });
  function check() {
    if (d !== drafts.get(name) || d.rev !== ticket.rev || saveJobs.has(name) || saveBlocked.has(name) ||
        changedExternally() || (d.savedSig && d.savedSig !== ticket.liveSig) ||
        (!ticket.original && d.dirty)) throw conflict();
  }
  check();
  await backupPut(name, d.toPreset(), "搬到新版前");
  check();
  const history = d.history.slice(), dirty = d.dirty, previousSkip = d.skipBackupOnce;
  d.skipBackupOnce = true;
  mutate(d, "搬到新版", x => x.replaceWith(data));
  const submitted = d.rev;
  try {
    await saveDraft(name, "搬到新版");
  } catch (err) {
    // 失败时只回滚这一步，不能撤销其他来源刚做的编辑。重试仍从对比快照开始。
    if (drafts.get(name) === d && d.rev === submitted) {
      d.undo();
      d.history = history;
      d.dirty = dirty;
      d.skipBackupOnce = previousSkip;
      ticket.rev = d.rev;
      notifyDraft(name, "content");
    }
    throw err;
  }
  setFocusPreset(name);
  return name;
}

async function presetDiffPreview({ oldDraft, baseNewDraft: base, model, state, options, position, checks, pending }) {
  const names = new Set(listPresets().map(n => n.toLowerCase()));
  const name = base.name + " · 迁移";
  let copy = name;
  for (let i = 2; names.has(copy.toLowerCase()); i++) copy = name + " " + i;
  const active = [oldDraft, base].some(d => d.installed && currentPresetName() === d.name);
  const body = el(`<div class="pa-pdiff-form">
    <fieldset><legend>写入目标</legend>
      <label><input type="radio" name="pd-target" value="copy" checked>生成新版副本</label>
      <div data-copy><input class="pa-input" aria-label="副本名称" value="${esc(copy)}">
        <label><input type="checkbox" data-select ${active ? "checked" : ""}>写入后切换到此预设</label></div>
      <label><input type="radio" name="pd-target" value="direct" ${base.installed ? "" : "disabled"}>直接写入原新版${base.installed ? "" : "（本地文件只可生成副本）"}</label>
    </fieldset>
    <button class="pa-pdiff-notice" data-pending></button>
    <div data-plan></div>
    <p class="pa-pdiff-warning" role="alert" hidden></p>
  </div>`);
  const target = body.querySelector("[value=copy]"), changeList = body.querySelector("[data-plan]");
  const error = body.querySelector("[role=alert]"), review = body.querySelector("[data-pending]");
  let busy = false, result, prepared, mask;
  const cards = new Map();
  const title = el("<h3></h3>");
  changeList.append(title);
  function draw() {
    const rows = model.rows.filter(r => state.changed.has(r.id));
    prepared = presetDiffPrepare(base, rows, state, options, prepared?.d);
    const moved = new Map(prepared.plans.map(p => [p.r.id, p]));
    const deps = presetRegexFormatDeps(oldDraft, base, prepared.plans.map(p => p.content));
    prepared.plans.forEach((p, i) => { p.deps = deps[i]; });
    review.hidden = !pending().length;
    review.textContent = `还有 ${pending().length} 条待核对，查看 ›`;
    const checkbox = (key, label, on) => `<label><input type="checkbox" data-option="${key}" ${on ? "checked" : ""}>${esc(label)}</label>`;
    title.textContent = `已改 ${rows.length} 条`;
    for (const [id, card] of cards) {
      if (state.changed.has(id)) continue;
      card.node.remove();
      cards.delete(id);
    }
    let prev = title;
    for (const r of rows) {
      const plan = moved.get(r.id), opt = options.get(r.id);
      const line = [];
      if (state.switches.has(r.id)) line.push("开关由" + (r.b.on ? "开改为关" : "关改为开"));
      if (state.bodies.has(r.id)) line.push("采用旧版正文");
      if (plan) line.push("搬入 · " + (r.a.on ? "开" : "关"));
      const wrap = plan ? plan.canWrap && plan.target.varName : state.bodies.has(r.id) && presetDiffShape(r)?.target.varName;
      const html = `<div class="pa-pdiff-plan" data-id="${r.id}"><b>${esc(r.name)}</b><span>${line.join("，")}</span>
        ${plan ? `<button class="pa-link" data-adjust>位置：${esc(presetDiffPosition(base, state.moves.get(r.id)))} · 更改</button>` : ""}
        ${wrap ? checkbox("wrap", "套用新版变量「" + wrap + "」的写法", opt?.wrap) : ""}
        ${plan ? `<small>思维链接入检查 · ${esc(plan.hook.text || plan.hook.question || "可接入")}</small>
          ${plan.hook.status === "hook" ? checkbox("hook", "接入思维链", plan.hookOn) : ""}
          ${plan.deps.length ? `<small>缺少显示正则：${esc(plan.deps.map(x => x.name).join("、"))}</small>` : ""}` : ""}
      </div>`;
      const card = cards.get(r.id);
      if (card?.html !== html) {
        const node = el(html);
        if (card) card.node.replaceWith(node);
        else prev.after(node);
        cards.set(r.id, { node, html });
      }
      prev = cards.get(r.id).node;
    }
    if (mask) mask.querySelector(".pa-btn-primary").disabled = !rows.length;
  }
  body.onchange = e => {
    body.querySelector("[data-copy]").hidden = !target.checked;
    if (e.target.dataset.option) {
      const id = Number(e.target.closest("[data-id]").dataset.id);
      state.option(model.rows[id], e.target.dataset.option, e.target.checked);
      const key = e.target.dataset.option;
      draw();
      changeList.querySelector(`[data-id="${id}"] [data-option="${key}"]`)?.focus({ preventScroll: true });
    }
  };
  review.onclick = async () => { await checks(); prepared = null; draw(); };
  changeList.onclick = async e => {
    const btn = e.target.closest("[data-adjust]");
    if (!btn) return;
    const id = Number(btn.closest("[data-id]").dataset.id);
    if (await position(model.rows[id], btn)) {
      draw();
      changeList.querySelector(`[data-id="${id}"] [data-adjust]`)?.focus({ preventScroll: true });
    }
  };
  async function submit(w) {
    if (busy || !state.changed.size) return false;
    busy = true;
    const buttons = w.querySelectorAll(".pa-sheet-actions button");
    buttons.forEach(b => { b.disabled = true; });
    body.inert = true;
    error.hidden = true;
    try {
      const deps = new Set(prepared.plans.flatMap(p => p.deps.map(rule => rule.index)));
      const data = presetDiffApply(prepared).toPreset();
      const saved = await writePresetDiff(base, data, target.checked ? body.querySelector(".pa-input").value.trim() : null, body.querySelector("[data-select]").checked);
      result = { saved, source: oldDraft, deps };
      toast(`已将 ${state.changed.size} 条更改写入「${saved}」`, "success");
      return true;
    } catch (err) {
      error.hidden = false;
      error.textContent = err.message;
      scrollToView(error);
      prepared = null;
      draw();
      busy = false;
      body.inert = false;
      buttons.forEach(b => { b.disabled = false; });
      return false;
    }
  }
  draw();
  await sheet({ title: "预览更改", wide: true, noFocus: true, body, cls: "pa-pdiff-preview", beforeDismiss: () => !busy,
    onMount: w => { mask = w; }, actions: [{ label: "返回对比", value: null }, { label: "确认写入", kind: "primary", validate: submit, value: true }] });
  return result;
}
