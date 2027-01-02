// 缝合 → 搬到新版。文件用 Draft 引用表示，已安装预设用名称表示，同名文件也可独立比较。
async function pickVersions(old, neu, files, readSourceFile) {
  const choices = [old, neu], names = listPresets();
  const body = el(`<div class="pa-pdiff-vpick">${["旧版", "新版"].map((label, i) => `
    ${i ? '<div class="pa-pdiff-vswap-row"><button type="button" class="pa-btn pa-btn-s pa-pdiff-vswap" data-swap>⇄ 互换新旧</button></div>' : ""}
    <div class="pa-pdiff-vcard">
      <div class="pa-pdiff-vhead">
        <span class="pa-pdiff-vlabel">${label}</span>
        <label class="pa-pdiff-filebtn">读取本地 JSON<input type="file" accept=".json,application/json" data-file="${i}" hidden></label>
      </div>
      <select class="pa-select" data-side="${i}" aria-label="${label}预设"></select>
    </div>`).join("")}</div>`);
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

// 先放纯文本，标注完成后仍使用同一行和单选状态。任务只属于当前快照和当前展开项。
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
  function render(box, r, onPaint) {
    cancel(r.id);
    const key = rev + ":" + r.id;
    const text = (content, cls = "") => `<div class="pa-pdiff-text ${cls}">${content}</div>`;
    const a = r.a?.content, b = r.b?.content;
    const vbtn = (version, label) => `<button type="button" class="pa-pdiff-vbtn" role="radio" data-version="${version}"><span>${label}</span><i aria-hidden="true"></i></button>`;
    const tblHead = `<div class="pa-pdiff-tblhead" role="radiogroup" aria-label="采用哪版正文">${vbtn("old", "旧版")}${vbtn("new", "新版")}</div>`;
    const pair = (leftHtml, rightHtml, hasOld = true, hasNew = true) =>
      `<div class="pa-pdiff-pair${hasOld ? "" : " is-only-new"}${hasNew ? "" : " is-only-old"}">` +
      `<div class="pa-pdiff-col pa-pdiff-col-old" data-side="old"><span class="pa-pdiff-sidetag">旧版</span>${text(leftHtml)}</div>` +
      `<div class="pa-pdiff-col pa-pdiff-col-new" data-side="new"><span class="pa-pdiff-sidetag">新版</span>${text(rightHtml)}</div></div>`;
    if (!r.body) {
      const tag = r.a && r.b ? "两版相同" : r.a ? "旧版正文" : "新版正文";
      box.innerHTML = `<div class="pa-pdiff-single"><div class="pa-pdiff-single-head"><span class="pa-pdiff-coltag">${tag}</span></div><div class="pa-pdiff-viewport pa-pdiff-single-body">${text(esc(a ?? b))}</div></div>`;
      return;
    }
    const jump = box.parentElement.querySelector(".pa-pdiff-jump");
    const task = { seq: ++serial };
    tasks.set(r.id, task);
    const left = a.split("\n"), right = b.split("\n");
    const short = a.length + b.length <= 3000;
    box.innerHTML = tblHead + '<div class="pa-pdiff-viewport"></div>';
    const viewport = box.querySelector(".pa-pdiff-viewport");
    if (!short) {
      viewport.innerHTML = pair(left.map(esc).join("\n"), right.map(esc).join("\n"), true, true);
      onPaint?.();
    }
    function* markup() {
      const raw = yield* presetDiffRanges(left, right);
      // 合并夹在两段改动之间的纯空行，避免多行增删被空行切碎成大量零散片段。
      const ranges = [];
      for (let idx = 0; idx < raw.length; idx++) {
        const cur = { ...raw[idx] };
        const prev = ranges[ranges.length - 1];
        const next = raw[idx + 1];
        if (cur.same && prev && !prev.same && next && !next.same && left.slice(cur.i, cur.x).every(s => !s.trim())) {
          prev.x = next.x;
          prev.y = next.y;
          idx++;
        } else {
          ranges.push(cur);
        }
      }
      const html = [];
      let spot = 0;
      const span = (s, side, n) => s ? `<span class="pa-pdiff-${side}" data-spot="${n}">${esc(s)}</span>` : "";
      for (const { same, i, j, x, y } of ranges) {
        if (same) {
          const content = esc(left.slice(i, x).join("\n"));
          html.push(`<div class="pa-pdiff-same"><span class="pa-pdiff-coltag">两版相同</span><div class="pa-pdiff-same-cols">${text(content)}${text(content, "pa-pdiff-repeat")}</div></div>`);
        } else {
          const leftLines = [], rightLines = [];
          let adjacent = false;
          const len = Math.max(x - i, y - j);
          for (let k = 0; k < len; k++) {
            const hasL = i + k < x, hasH = j + k < y;
            const l = hasL ? left[i + k] : "", h = hasH ? right[j + k] : "";
            if (!hasL) {
              if (!adjacent) spot++;
              rightLines.push(h ? span(h, "ins", spot) : "");
              adjacent = true;
            } else if (!hasH) {
              if (!adjacent) spot++;
              leftLines.push(l ? span(l, "del", spot) : "");
              adjacent = true;
            } else {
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
              leftLines.push(one.join(""));
              rightLines.push(two.join(""));
            }
            if (!(k % 32)) yield;
          }
          html.push(pair(leftLines.join("\n"), rightLines.join("\n"), i < x, j < y));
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
      viewport.replaceChildren(fragment);
      onPaint?.();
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
        const target = viewport.querySelector(`[data-spot="${index}"]`);
        if (target) {
          const vr = viewport.getBoundingClientRect(), tr = target.getBoundingClientRect();
          viewport.scrollTop += tr.top - vr.top - Math.max(20, viewport.clientHeight * 0.25);
        }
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
  const ver = (label, d) => `<span class="pa-pdiff-ver-side"><small>${label}${d.installed ? "" : " · 本地"}</small><b>${esc(d.name)}</b></span>`;
  const root = el(`<div class="pa-pdiff">
    <header class="pa-pdiff-top">
      <h2 class="pa-pdiff-pagetitle">搬到新版</h2>
      <div class="pa-pdiff-vbar">
        <button type="button" class="pa-pdiff-ver" data-pd="pick" title="切换预设" aria-label="切换预设，旧版 ${esc(oldDraft.name)}，新版 ${esc(baseNewDraft.name)}">${ver("旧版", oldDraft)}<span class="pa-pdiff-ver-sep" aria-hidden="true">→</span>${ver("新版", baseNewDraft)}</button>
        <button type="button" class="pa-icon-btn pa-pdiff-swap" data-pd="swap" title="互换新旧版本" aria-label="互换新旧版本"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10h12l-3.5-3.5M17 14H5l3.5 3.5"/></svg></button>
      </div>
      <div class="pa-pdiff-top-acts">
        <button type="button" class="pa-pdiff-undo" data-pd="undo" disabled>撤销</button>
        <button type="button" class="pa-icon-btn pa-close pa-pdiff-close" data-pd="back" aria-label="关闭"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </div>
    </header>
    <div class="pa-pdiff-tools">
      <nav class="pa-pdiff-tabs" aria-label="差异分类">${tabs.map(([key, label]) => `<button type="button" data-tab="${key}">${label}</button>`).join("")}</nav>
      <div class="pa-pdiff-filter">
        <div class="pa-pdiff-search">${ICON.search}<input type="search" class="pa-pdiff-qinput" placeholder="名称或正文搜索" aria-label="名称或正文搜索"></div>
        <button type="button" class="pa-pdiff-pill" data-pd="group">分组 ▾</button>
        <label class="pa-pdiff-only"><input type="checkbox" data-only><span>仅旧版已开</span></label>
      </div>
    </div>
    <div class="pa-pdiff-scroll">
      <button type="button" class="pa-pdiff-notice" data-pd="checks"></button>
      <button type="button" class="pa-pdiff-done-bar" data-pd="checks-done" hidden></button>
      <div class="pa-pdiff-list"></div>
    </div>
    <footer class="pa-pdiff-foot">
      <button type="button" class="pa-btn" data-pd="quick">快速迁移</button>
      <span class="pa-pdiff-tally" aria-live="polite"></span>
      <button type="button" class="pa-btn pa-btn-primary" data-pd="preview" disabled>预览更改</button>
    </footer></div>`);
  const $pd = sel => root.querySelector(sel);
  const list = $pd(".pa-pdiff-list"), scroll = $pd(".pa-pdiff-scroll"), search = $pd("[type=search]");
  let mask, timer, composing = false, hits = [], leaving = false;
  const pending = (pool = model.checks) => pool.filter(r => !state.reviews.has(r.id));
  const onOff = on => on ? "开" : "关";
  const locked = r => r.related?.some(x => !state.reviews.has(x.id));
  const entryLabel = r => [r.rename && "原名 " + r.a.name, r.toggle && "开关", r.body && "正文", r.review || (r.kind === "old" && "有缝合记录"), r.related && "疑似合并"].filter(Boolean).join(" · ");
  const askDiscard = () => !(state.changed.size || state.reviews.size) ||
    confirmBox("放弃本次对比更改？", "本次选择和核对记录会一起清空。", "放弃", true, "继续对比");
  function noticeBreakdown(todo) {
    const types = new Map();
    for (const r of todo) types.set(r.review, (types.get(r.review) || 0) + 1);
    return [...types].map(([k, n]) => k + " " + n).join(" · ");
  }
  function summary() {
    const todo = pending();
    const banner = $pd(".pa-pdiff-notice");
    banner.hidden = !todo.length;
    const sig = todo.length + ":" + noticeBreakdown(todo);
    if (banner.dataset.sig !== sig) {
      banner.dataset.sig = sig;
      banner.innerHTML = `<div class="pa-pdiff-notice-main"><span class="pa-pdiff-notice-dot" aria-hidden="true"></span><b>待核对 ${todo.length} 条</b><span class="pa-pdiff-notice-sub">${esc(noticeBreakdown(todo))}</span></div><span class="pa-pdiff-notice-go">查看 ›</span>`;
    }
    const doneBar = $pd(".pa-pdiff-done-bar");
    doneBar.hidden = !model.checks.length || !!todo.length;
    if (!doneBar.hidden) doneBar.innerHTML = `<span>已处理全部 ${model.checks.length} 条核对</span><span>查看已处理 ›</span>`;
    const tally = $pd(".pa-pdiff-foot .pa-pdiff-tally");
    tally.textContent = `已改 ${state.changed.size} 条`;
    tally.classList.toggle("is-active", state.changed.size > 0);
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
      end.classList.toggle("is-review", !moved && !!r.review);
    }
    const position = node.querySelector("[data-pos]");
    if (position) position.textContent = presetDiffPosition(baseNewDraft, moved || positions.get(r.id) || r.anchor);
    const useOld = state.bodies.has(r.id), isLocked = !!locked(r);
    for (const radio of node.querySelectorAll("[role=radio]")) {
      const selected = useOld === (radio.dataset.version === "old");
      radio.setAttribute("aria-checked", String(selected));
      radio.tabIndex = selected ? 0 : -1;
      radio.querySelector("i").textContent = selected ? "✓" : "";
      radio.disabled = radio.dataset.version === "old" && isLocked;
    }
    for (const col of node.querySelectorAll(".pa-pdiff-col[data-side]")) {
      col.classList.toggle("is-chosen", useOld === (col.dataset.side === "old"));
    }
  }
  function count(g) {
    const h = heads.get(g);
    if (!h) return;
    const n = g.rows.filter(r => state.changed.has(r.id)).length;
    h.querySelector("small").innerHTML = `${esc(h.dataset.count)} 条差异${n ? ` <em class="pa-pdiff-gchanged">· 已改 ${n}</em>` : ""}`;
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
    const stDot = !r.a ? "" : `<i class="pa-pdiff-dot${r.a.on ? " is-on" : ""}" aria-hidden="true"></i>`;
    const stText = !r.a ? "新增" : (r.b ? "旧版" : "仅旧版") + " · " + onOff(r.a.on);
    const meta = entryLabel(r);
    return `<article class="pa-pdiff-row" data-r="${r.id}"><div class="pa-pdiff-line">
      <button type="button" data-pd="expand" aria-expanded="false">${ICON.caret}<span class="pa-pdiff-title"><b>${esc(r.name)}</b>${meta ? `<small>${esc(meta)}</small>` : ""}</span></button>
      <span class="pa-pdiff-status">${stDot}${stText}</span>
      <button type="button" data-pd="action" ${r.b ? 'role="switch"' : ""}></button></div></article>`;
  }
  function fold(g, header, diffRows) {
    const expanded = open.has(g.key);
    header.setAttribute("aria-expanded", String(expanded));
    const existing = header.nextElementSibling;
    if (existing) existing.remove();
    if (!expanded) {
      for (const r of g.rows) { reader.cancel(r.id); nodes.delete(r.id); }
      return;
    }
    const container = el(`<div class="pa-pdiff-gbody">${diffRows.map(item).join("")}</div>`);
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
      `<section class="pa-pdiff-group"><button type="button" class="pa-pdiff-head" data-section="${i}" data-count="${rows.length}" aria-expanded="false">${ICON.caret}<b>${esc(g.name)}</b><small></small></button></section>`
    ).join("") || '<p class="pa-pdiff-empty">没有符合条件的差异</p>';
    for (const h of list.querySelectorAll("[data-section]")) {
      const { g, rows } = visible[h.dataset.section];
      heads.set(g, h);
      count(g);
      h.onclick = () => {
        if (open.has(g.key)) open.delete(g.key);
        else open.add(g.key);
        fold(g, h, rows);
      };
      fold(g, h, rows);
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
    const box = el(`<div class="pa-pdiff-detail">
      ${r.kind === "old" ? `<div class="pa-pdiff-place"><div class="pa-pdiff-place-info"><div>落点：<b data-pos></b></div><small>${r.a.record ? "有缝合记录" : "无缝合记录"}，搬入后沿用旧版开关</small></div><button type="button" class="pa-pdiff-posbtn" data-pd="position">更改</button></div>` : ""}
      ${r.body ? `<div class="pa-pdiff-jump" hidden><button type="button" data-dir="-1">‹ 上一处</button><span></span><button type="button" data-dir="1">下一处 ›</button></div>` : ""}
      ${shape ? `<p class="pa-pdiff-warning">新版改用了变量『${esc(shape.target.varName)}』包裹，直接用旧版正文可能无法发送；可在预览中套用新版写法</p>` : ""}
      ${r.related ? '<button type="button" class="pa-pdiff-relbtn" data-pd="checks">存在疑似合并的旧版条目，先核对 ›</button>' : ""}
      <div class="pa-pdiff-content${r.body ? " is-body" : ""}"></div>
      ${r.body ? '<button type="button" class="pa-pdiff-collapse" data-pd="collapse">收起正文</button>' : ""}
    </div>`);
    trigger.setAttribute("aria-expanded", "true");
    node.append(box);
    patchRow(r);
    reader.render(box.querySelector(".pa-pdiff-content"), r, () => patchRow(r));
  }
  async function quick() {
    if (composing) return;
    if (filter.q !== search.value) { filter.q = search.value; filterList(); }
    const checked = { same: true, moved: true, different: false };
    const body = el(`<div class="pa-pdiff-form pa-pdiff-quick"></div>`);
    let quickMask = null;
    function renderQuick() {
      const rows = hits.filter(r => !r.review && !r.related);
      const n = rows.filter(r => r.toggle && !r.body).length;
      const m = rows.filter(r => r.kind === "old" && r.a.record && r.anchor && !state.moves.has(r.id)).length;
      const k = rows.filter(r => r.toggle && r.body).length;
      const skipped = hits.filter(r => r.review && !state.reviews.has(r.id));
      const rowOpt = (key, label, sub, num) => `<label class="pa-pdiff-qopt${num ? "" : " is-disabled"}">
        <input type="checkbox" name="${key}" ${checked[key] && num ? "checked" : ""} ${num ? "" : "disabled"}>
        <span class="pa-pdiff-qopt-body"><b>${label}</b><small>${sub}</small></span>
        <span class="pa-pdiff-qopt-num">${num} 条</span>
      </label>`;
      body.innerHTML = `<div class="pa-pdiff-qlist">
        ${rowOpt("same", "正文一致，恢复旧版开关", "按旧版条目开关状态批量同步", n)}
        ${rowOpt("moved", "搬入有记录且位置明确的条目", "保留旧版开关与思维链接入记录", m)}
        ${rowOpt("different", "正文已改，仅恢复旧版开关", "保留新版正文，只改开关", k)}
      </div>
      ${skipped.length ? `<button type="button" class="pa-pdiff-notice pa-pdiff-qskip" data-qskip><div class="pa-pdiff-notice-main"><span class="pa-pdiff-notice-dot" aria-hidden="true"></span><b>跳过 ${skipped.length} 条待核对</b><span class="pa-pdiff-notice-sub">${esc(noticeBreakdown(skipped))}</span></div><span class="pa-pdiff-notice-go">查看 ›</span></button>` : '<p class="pa-hint">当前筛选范围（含折叠分组）内没有跳过的待核对项。</p>'}`;
      body.querySelectorAll("input[type=checkbox]").forEach(inp => {
        inp.onchange = () => { checked[inp.name] = inp.checked; };
      });
      const skipBtn = body.querySelector("[data-qskip]");
      if (skipBtn) skipBtn.onclick = async () => {
        await checks(null, { rows: skipped, title: "本次跳过的待核对", hint: "以下条目未纳入批量迁移，处理后返回并重算可迁移条数。" });
        renderQuick();
      };
      if (quickMask) {
        const any = (checked.same && n) || (checked.moved && m) || (checked.different && k);
        const btn = quickMask.querySelector(".pa-sheet-actions .pa-btn-primary");
        if (btn) btn.disabled = !any && !n && !m && !k;
      }
    }
    renderQuick();
    if (await sheet({ title: "快速迁移", body, place: "center", onMount: w => { quickMask = w; }, actions: [
      { label: "取消", value: null }, { label: "应用到草稿", kind: "primary", value: true }
    ] })) {
      const rows = hits.filter(r => !r.review && !r.related);
      patch(state.quick(rows, Object.fromEntries([...body.querySelectorAll("input[type=checkbox]")].map(v => [v.name, v.checked]))));
    }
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
  async function checks(start, scope = null) {
    const pool = scope?.rows || model.checks;
    const hitIdSet = scope?.filterHitIds || null;
    const body = el(`<div class="pa-pdiff-review">
      ${scope?.hint ? `<p class="pa-hint pa-pdiff-rev-hint">${esc(scope.hint)}</p>` : ""}
      <section class="pa-pdiff-rev-sec"><h3 class="pa-pdiff-rev-h"></h3><div class="pa-pdiff-rev-list" data-todo></div></section>
      <section class="pa-pdiff-rev-sec"><h3 class="pa-pdiff-rev-h"></h3><div class="pa-pdiff-rev-list" data-done></div></section>
    </div>`);
    const todo = body.querySelector("[data-todo]"), done = body.querySelector("[data-done]");
    const decisionLabels = { keep: "已保留新版", ignore: "已忽略", move: "已选搬入", toggle: "已改候选开关" };
    const rows = new Map();
    function totals() {
      for (const [box, label] of [[todo, "待核对"], [done, "已处理"]]) {
        box.parentElement.hidden = !box.childElementCount;
        box.previousElementSibling.textContent = label + " " + box.childElementCount + " 条";
      }
    }
    function place(r) {
      const decision = state.reviews.get(r.id);
      const row = rows.get(r.id);
      const outOfFilter = hitIdSet && !hitIdSet.has(r.id);
      const badge = decision ? decisionLabels[decision] || decision : r.review;
      row.querySelector("small").textContent = badge + (outOfFilter ? " · 不在当前筛选" : "");
      row.classList.toggle("is-resolved", !!decision);
      (decision ? done : todo).append(row);
    }
    for (const r of pool) {
      rows.set(r.id, el(`<div class="pa-pdiff-rev-card" data-review="${r.id}"><button type="button" class="pa-pdiff-head" data-review-act="read" aria-expanded="false">${ICON.caret}<b>${esc(r.name)}</b><small></small></button></div>`));
      place(r);
    }
    totals();
    let current = null;
    function actionsHtml(r) {
      if (state.reviews.has(r.id)) return '<button type="button" class="pa-btn pa-btn-s" data-review-act="undo">撤销决定</button>';
      if (r.review === "疑似合并") {
        return `<button type="button" class="pa-btn pa-btn-s" data-review-act="move">仍另行搬入</button><button type="button" class="pa-btn pa-btn-primary pa-btn-s" data-review-act="keep">保留新版</button>`;
      }
      if (r.review === "对应不唯一") {
        return `<button type="button" class="pa-btn pa-btn-s" data-review-act="ignore">忽略</button><button type="button" class="pa-btn pa-btn-s" data-review-act="keep">保留新版</button><button type="button" class="pa-btn pa-btn-primary pa-btn-s" data-review-act="move">另行搬入</button>`;
      }
      if (r.review === "位置不明") {
        return `<button type="button" class="pa-btn pa-btn-s" data-review-act="ignore">忽略</button><button type="button" class="pa-btn pa-btn-primary pa-btn-s" data-review-act="move">选位置并搬入</button>`;
      }
      return `<button type="button" class="pa-btn pa-btn-s" data-review-act="ignore">忽略</button><button type="button" class="pa-btn pa-btn-primary pa-btn-s" data-review-act="move">搬入（保持${onOff(r.a.on)}）</button>`;
    }
    function show(r) {
      if (current) {
        rows.get(current.id)?.querySelector("button")?.setAttribute("aria-expanded", "false");
        rows.get(current.id)?.querySelector(".pa-pdiff-explain")?.remove();
      }
      current = r;
      if (!r || !rows.has(r.id)) return;
      const row = rows.get(r.id), button = row.querySelector("button");
      const curPos = state.moves.get(r.id) || positions.get(r.id) || r.anchor;
      button.setAttribute("aria-expanded", "true");
      row.append(el(`<div class="pa-pdiff-explain">
        <div class="pa-pdiff-rev-meta">
          <span>旧版 <b>${onOff(r.a.on)}</b></span>
          <span class="pa-pdiff-rev-pos">落点 <b data-rev-pos>${esc(presetDiffPosition(baseNewDraft, curPos))}</b></span>
          <button type="button" class="pa-pdiff-posbtn" data-review-act="pos">更改</button>
        </div>
        <div class="pa-pdiff-rev-box"><span class="pa-pdiff-coltag">旧版正文</span><div class="pa-pdiff-text">${esc(r.a.content)}</div></div>
        ${(r.candidates || []).map(e => {
          const tRow = r.targets?.find(x => x.b === e);
          const tOn = tRow ? (state.switches.get(tRow.id) ?? e.on) : e.on;
          const canToggle = r.review === "疑似合并" && !state.reviews.has(r.id) && tRow;
          return `<div class="pa-pdiff-rev-box is-cand"><div class="pa-pdiff-rev-boxhead"><span class="pa-pdiff-coltag">新版候选 · ${esc(e.name)}（当前${onOff(tOn)}）</span>${canToggle ? `<button type="button" class="pa-pdiff-posbtn" data-review-act="toggle-target" data-tid="${tRow.id}" data-want="${tOn ? 0 : 1}">只改此条为${onOff(!tOn)}</button>` : ""}</div><div class="pa-pdiff-text">${esc(e.content)}</div></div>`;
        }).join("")}
        <div class="pa-pdiff-decisions">${actionsHtml(r)}</div>
      </div>`));
      scrollToView(button, "start");
    }
    body.onclick = async e => {
      const btn = e.target.closest("[data-review-act]");
      if (!btn) return;
      const r = model.rows[btn.closest("[data-review]").dataset.review];
      const action = btn.dataset.reviewAct;
      if (action === "read") return show(current === r ? null : r);
      if (action === "pos") {
        if (await position(r, btn, false)) show(r);
        return;
      }
      if (action === "toggle-target") {
        const target = model.rows[Number(btn.dataset.tid)];
        patch(state.decideToggleTarget(r, target, btn.dataset.want === "1"));
      } else {
        if (!await decide(r, action === "undo" ? undefined : action, btn)) return;
      }
      show(null);
      place(r);
      totals();
      (todo.querySelector("button") || rows.get(r.id).querySelector("button")).focus({ preventScroll: true });
    };
    await sheet({ title: scope?.title || "核对条目", body, cls: "pa-pdiff-review-sheet", wide: true, noFocus: true,
      onMount: () => show(start || (pool.length === 1 ? pool[0] : null)), actions: [{ label: "返回对比", value: true }] });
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
    if (running) reader.render(content, r, () => patchRow(r));
  }
  root.addEventListener("keydown", e => {
    const btn = e.target.closest("[data-version]");
    if (!btn || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter", " "].includes(e.key)) return;
    e.preventDefault();
    const group = btn.closest(".pa-pdiff-tblhead, .pa-pdiff-pair") || btn.parentElement;
    const next = e.key.startsWith("Arrow")
      ? group.querySelector(`[data-version="${e.key === "ArrowLeft" || e.key === "ArrowUp" ? "old" : "new"}"]`)
      : btn;
    if (!next) return;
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
  $pd("[data-only]").onchange = e => {
    filter.only = e.target.checked;
    e.target.closest(".pa-pdiff-only")?.classList.toggle("is-on", filter.only);
    filterList();
  };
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
      btn.classList.toggle("is-on", !!key);
      return filterList();
    }
    if (act === "quick") return quick();
    if (act === "checks" || act === "checks-done") return checks(r?.related?.[0]);
    if (act === "preview") {
      try {
        const hitIds = new Set(hits.map(x => x.id));
        const result = await presetDiffPreview({ oldDraft, baseNewDraft, model, state, options, position, checks, pending, hitIds });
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

async function presetDiffPreview({ oldDraft, baseNewDraft: base, model, state, options, position, checks, pending, hitIds }) {
  const names = new Set(listPresets().map(n => n.toLowerCase()));
  const name = base.name + " · 迁移";
  let copy = name;
  for (let i = 2; names.has(copy.toLowerCase()); i++) copy = name + " " + i;
  const active = [oldDraft, base].some(d => d.installed && currentPresetName() === d.name);
  const body = el(`<div class="pa-pdiff-form pa-pdiff-prev">
    <div class="pa-pdiff-sec-label">写入目标</div>
    <div class="pa-pdiff-targets">
      <div class="pa-pdiff-tcard is-selected" data-tcard="copy">
        <label class="pa-pdiff-tradio"><input type="radio" name="pd-target" value="copy" checked><span><b>生成新版副本</b><small>不改动原新版预设，最安全</small></span></label>
        <div class="pa-pdiff-copybox" data-copy>
          <input class="pa-input" aria-label="副本名称" value="${esc(copy)}">
          <label class="pa-pdiff-checkrow"><input type="checkbox" data-select ${active ? "checked" : ""}><span>写入后切换到此预设</span></label>
        </div>
      </div>
      <div class="pa-pdiff-tcard${base.installed ? "" : " is-disabled"}" data-tcard="direct">
        <label class="pa-pdiff-tradio"><input type="radio" name="pd-target" value="direct" ${base.installed ? "" : "disabled"}><span><b>直接写入原新版</b><small>${base.installed ? "写入前自动备份，可在顶栏撤销" : "本地文件只可生成副本"}</small></span></label>
      </div>
    </div>
    <button type="button" class="pa-pdiff-notice" data-pending></button>
    <div class="pa-pdiff-planlist" data-plan></div>
    <p class="pa-pdiff-warning" role="alert" hidden></p>
  </div>`);
  const target = body.querySelector("[value=copy]"), changeList = body.querySelector("[data-plan]");
  const error = body.querySelector("[role=alert]"), review = body.querySelector("[data-pending]");
  let busy = false, result, prepared, mask;
  const cards = new Map();
  const title = el('<div class="pa-pdiff-sec-label"></div>');
  changeList.append(title);
  function syncTargetCards() {
    const isCopy = target.checked;
    body.querySelector("[data-copy]").hidden = !isCopy;
    body.querySelector('[data-tcard="copy"]').classList.toggle("is-selected", isCopy);
    body.querySelector('[data-tcard="direct"]').classList.toggle("is-selected", !isCopy);
  }
  function draw() {
    const rows = model.rows.filter(r => state.changed.has(r.id));
    prepared = presetDiffPrepare(base, rows, state, options, prepared?.d);
    const moved = new Map(prepared.plans.map(p => [p.r.id, p]));
    const deps = presetRegexFormatDeps(oldDraft, base, prepared.plans.map(p => p.content));
    prepared.plans.forEach((p, i) => { p.deps = deps[i]; });
    const todo = pending();
    const outCount = hitIds ? todo.filter(x => !hitIds.has(x.id)).length : 0;
    review.hidden = !todo.length;
    if (todo.length) {
      review.innerHTML = `<div class="pa-pdiff-notice-main"><span class="pa-pdiff-notice-dot" aria-hidden="true"></span><b>还有 ${todo.length} 条待核对</b>${outCount ? `<span class="pa-pdiff-notice-sub">含 ${outCount} 条不在当前筛选内</span>` : ""}</div><span class="pa-pdiff-notice-go">查看 ›</span>`;
    }
    const checkbox = (key, label, on) => `<label class="pa-pdiff-checkrow"><input type="checkbox" data-option="${key}" ${on ? "checked" : ""}><span>${esc(label)}</span></label>`;
    title.textContent = `更改明细（共 ${rows.length} 条）`;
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
      const showHookNote = plan && (plan.hook.status !== "skip" || r.a.record?.cot);
      const html = `<div class="pa-pdiff-plan" data-id="${r.id}">
        <div class="pa-pdiff-plan-head"><b>${esc(r.name)}</b><span class="pa-pdiff-plan-tag">${esc(line.join("，"))}</span></div>
        ${plan ? `<div class="pa-pdiff-plan-pos"><span>位置：${esc(presetDiffPosition(base, state.moves.get(r.id)))}</span><button type="button" class="pa-pdiff-posbtn" data-adjust>更改</button></div>` : ""}
        ${wrap ? checkbox("wrap", "套用新版变量「" + wrap + "」的写法", opt?.wrap) : ""}
        ${plan ? `${showHookNote ? `<small class="pa-pdiff-plan-note">思维链：${esc(plan.hook.text || plan.hook.question || "可接入")}</small>` : ""}
          ${plan.hook.status === "hook" ? checkbox("hook", "接入思维链", plan.hookOn) : ""}
          ${plan.deps.length ? `<small class="pa-pdiff-plan-note is-warn">缺少显示正则：${esc(plan.deps.map(x => x.name).join("、"))}</small>` : ""}` : ""}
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
    syncTargetCards();
    if (e.target.dataset.option) {
      const id = Number(e.target.closest("[data-id]").dataset.id);
      state.option(model.rows[id], e.target.dataset.option, e.target.checked);
      const key = e.target.dataset.option;
      draw();
      changeList.querySelector(`[data-id="${id}"] [data-option="${key}"]`)?.focus({ preventScroll: true });
    }
  };
  review.onclick = async () => { await checks(null, { filterHitIds: hitIds }); prepared = null; draw(); };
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
