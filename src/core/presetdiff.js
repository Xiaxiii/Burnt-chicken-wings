// 预设对比只读两个快照。行号是对比内的键，不拿预设中的名字或 identifier 拼选择器。
function buildPresetDiff(oldDraft, baseNewDraft) {
  function index(d) {
    return d.withReadIndex(() => {
      const stitched = d.preset.extensions?.presetAtelier?.stitched;
      const records = new Map((Array.isArray(stitched) ? stitched : []).filter(Boolean).map(r => [r.id, r]));
      const entries = [], byId = new Map();
      for (const o of d.order) {
        const id = o.identifier, p = d.prompt(id);
        if (byId.has(id)) continue;
        const marker = SYSTEM_MARKERS.has(id) || !!p?.marker;
        if (!marker && !p) continue;
        const gid = d.groupOf(id), content = String(p?.content ?? "");
        const e = { id, p, marker, gid, content, name: String(p?.name || id), on: o.enabled !== false,
          record: records.get(id), pos: entries.length, norm: content.replace(/\s+/g, "") };
        entries.push(e);
        byId.set(id, e);
      }
      // 分组可以断开，组外锚点取当前连续段末尾。
      let tail;
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (!e.gid || e.gid !== entries[i + 1]?.gid) tail = e.id;
        e.tail = tail;
      }
      return { entries, byId, groups: new Map(d.groups.groups.map(g => [g.id, g])) };
    });
  }
  const old = index(oldDraft), neu = index(baseNewDraft);
  const pairs = new Map(), taken = new Set();
  function buckets(list, key) {
    const pool = new Map();
    for (const e of list) {
      const k = key(e);
      if (!k) continue;
      if (!pool.has(k)) pool.set(k, []);
      pool.get(k).push(e);
    }
    return pool;
  }
  const remainingOld = () => old.entries.filter(e => !e.marker && !pairs.has(e));
  const remainingNew = () => neu.entries.filter(e => !e.marker && !taken.has(e));
  function match(key, method) {
    const a = buckets(remainingOld(), key), b = buckets(remainingNew(), key);
    for (const [k, list] of a) {
      const hits = b.get(k);
      if (list.length !== 1 || hits?.length !== 1) continue;
      const left = list[0], right = hits[0];
      if (method === "body" && left.name.trim() === right.name.trim()) continue;
      pairs.set(left, { right, method });
      taken.add(right);
    }
  }
  const nameKey = e => String(e.name || "").trim(), bodyKey = e => e.norm;
  match(e => e.id, "id");
  match(nameKey, "name");
  match(bodyKey, "body");
  const unmatched = remainingNew(), names = buckets(unmatched, nameKey), bodies = buckets(unmatched, bodyKey);
  const groupNames = buckets(neu.groups.values(), nameKey);
  const targets = new Map();
  for (const g of old.groups.values()) {
    const byName = groupNames.get(nameKey(g));
    targets.set(g.id, neu.groups.has(g.id) ? g.id : byName?.length === 1 ? byName[0].id : null);
  }
  const rows = [], groups = new Map(), byNew = new Map();
  function add(a, b, method) {
    const marker = !!(a?.marker || b?.marker);
    const kind = marker ? "marker" : !b ? "old" : !a ? "new" : "pair";
    const toggle = kind === "pair" && a.on !== b.on, body = kind === "pair" && a.content !== b.content;
    const rename = kind === "pair" && a.name !== b.name;
    const diff = !marker && (kind !== "pair" || toggle || body || rename);
    const gid = b ? b.gid : targets.get(a.gid);
    const missing = !b && a.gid && !gid;
    const key = missing ? "old:" + a.gid : gid ? "new:" + gid : "none";
    if (!groups.has(key)) groups.set(key, { key, name: (missing ? old.groups.get(a.gid) : neu.groups.get(gid))?.name || "未分组", rows: [] });
    const group = groups.get(key);
    const row = { id: rows.length, a, b, kind, toggle, body, rename, diff, method, gid, group, name: (b || a).name };
    group.rows.push(row);
    rows.push(row);
    if (b) byNew.set(b, row);
    return row;
  }
  let prev = null;
  for (const a of old.entries) {
    const pair = pairs.get(a);
    const b = a.marker ? (neu.byId.get(a.id)?.marker ? neu.byId.get(a.id) : null) : pair?.right;
    const r = add(a, b, pair?.method);
    if (b) { prev = b; continue; }
    if (a.marker) continue;
    if (prev) {
      r.anchor = prev.gid && prev.gid !== r.gid ? { at: "block", id: prev.tail } : { at: "row", id: prev.id };
    } else if (r.gid) r.anchor = { at: "gstart", gid: r.gid };
    else if (!neu.entries.length) r.anchor = { at: "top" };
  }
  for (const b of neu.entries) if (!byNew.has(b)) add(null, b);
  const GENERIC_TAGS = new Set(["div", "span", "p", "b", "i", "u", "s", "em", "strong", "br", "hr", "ul", "ol", "li", "pre", "code", "rule", "rules", "prompt", "prompts", "system", "text", "content", "note", "notes", "section", "item", "block", "info", "data", "output", "input", "format", "style", "cot", "thinking", "thought", "details", "summary", "blockquote", "h1", "h2", "h3", "h4"]);
  const stripMacros = s => String(s || "").replace(/\{\{[\s\S]*?\}\}/g, "").replace(/\s+/g, "");
  const extractTags = s => {
    const out = new Set();
    const t = String(s || "").replace(/\{\{[\s\S]*?\}\}/g, "");
    for (const m of t.matchAll(/<([a-zA-Z][\w:-]{1,32})(?:\s[^>]*)?>[\s\S]*?<\/\1>/g)) {
      const tag = m[1].toLowerCase();
      if (!GENERIC_TAGS.has(tag)) out.add(tag);
    }
    return out;
  };
  const grams3 = s => {
    const cap = s.length > 900 ? s.slice(0, 900) : s;
    const set = new Set();
    for (let k = 0; k + 3 <= cap.length; k++) set.add(cap.slice(k, k + 3));
    return set;
  };
  const mergePool = neu.entries.filter(e => {
    if (e.marker) return false;
    const row = byNew.get(e);
    return !row || row.kind === "new" || row.body;
  }).map(e => {
    const stripped = stripMacros(e.content);
    return { e, stripped, tags: stripped.length >= 8 ? extractTags(e.content) : null, grams: stripped.length >= 30 ? grams3(stripped) : null };
  });
  // 大预设下先用标签与步进 3-gram 倒排快速缩小候选，避免 O(N^2) 扫描。
  const byTag = new Map(), byGram = new Map();
  for (const cand of mergePool) {
    if (cand.tags) for (const tag of cand.tags) {
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(cand);
    }
    if (cand.grams) {
      let stepIdx = 0;
      for (const g of cand.grams) {
        if ((stepIdx++ & 3) !== 0) continue;
        let list = byGram.get(g);
        if (!list) { list = []; byGram.set(g, list); }
        if (list.length < 24) list.push(cand);
      }
    }
  }
  let next = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.a && r.b) next = r.b;
    if (r.kind !== "old") continue;
    if (!r.anchor && next) r.anchor = next.pos ? { at: "before", id: next.id } : { at: "top" };
    const a = r.a;
    // 只建议核对包含关系，绝不据此建立对应或覆盖一整条新正文。
    const same = names.get(nameKey(a)) || bodies.get(a.norm);
    if (same) {
      r.review = "对应不唯一";
      r.candidates = same;
    } else if ((a.on || a.record) && a.norm.length >= 4 && mergePool.length) {
      const aStripped = stripMacros(a.content);
      const aTags = aStripped.length >= 8 ? extractTags(a.content) : null;
      const aGrams = aStripped.length >= 30 ? grams3(aStripped) : null;
      let shortlist = mergePool;
      if (mergePool.length > 40) {
        const hitCounts = new Map();
        if (aTags) for (const tag of aTags) for (const c of byTag.get(tag) || []) hitCounts.set(c, (hitCounts.get(c) || 0) + 100);
        if (aGrams) {
          for (const g of aGrams) for (const c of byGram.get(g) || []) hitCounts.set(c, (hitCounts.get(c) || 0) + 1);
        } else {
          for (const c of mergePool) if (c.e.norm.length > a.norm.length && c.e.norm.includes(a.norm)) hitCounts.set(c, 100);
        }
        shortlist = [...hitCounts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12).map(x => x[0]);
      }
      const scored = [];
      for (const cand of shortlist) {
        let score = 0;
        if (cand.e.norm.length > a.norm.length && cand.e.norm.includes(a.norm)) {
          score = 2;
        } else if (aTags && cand.tags && aTags.size && cand.tags.size) {
          for (const tag of aTags) if (cand.tags.has(tag)) { score = 1.5; break; }
        }
        if (!score && aGrams && cand.grams && aGrams.size >= 28) {
          let hit = 0;
          for (const g of aGrams) if (cand.grams.has(g)) hit++;
          const rate = hit / aGrams.size;
          if (rate >= 0.35 && hit + 2 >= 30) score = rate;
        }
        if (score > 0) scored.push({ e: cand.e, score });
      }
      if (scored.length) {
        scored.sort((x, y) => y.score - x.score);
        const hits = scored.slice(0, 3).map(x => x.e);
        r.review = "疑似合并";
        r.candidates = hits;
        r.targets = hits.map(hit => byNew.get(hit)).filter(Boolean);
        for (const target of r.targets) (target.related ||= []).push(r);
      }
    }
    if (!r.review && !a.record) r.review = "无缝合记录";
    if (!r.review && !r.anchor) r.review = "位置不明";
  }
  return { old, neu, rows, groups: [...groups.values()], checks: rows.filter(r => r.review) };
}

// 只记变更前的值。一条操作可以改好几行，也可以同时更改搬入和核对决定。
function presetDiffState() {
  const switches = new Map(), bodies = new Map(), moves = new Map(), reviews = new Map(), undoStack = [];
  const positions = new Map(), options = new Map(), reviewToggles = new Map();
  const changed = new Set();
  function sync(id) {
    if (switches.has(id) || bodies.has(id) || moves.has(id)) changed.add(id);
    else changed.delete(id);
  }
  function step(fn) {
    const edits = [];
    fn((map, id, value) => {
      if (map.get(id) === value) return;
      edits.push([map, id, map.get(id)]);
      if (value === undefined) map.delete(id);
      else map.set(id, value);
      sync(id);
    });
    if (edits.length) undoStack.push(edits);
    return new Set(edits.map(e => e[1]));
  }
  function undo() {
    const edits = undoStack.pop() || [];
    for (const [map, id, prev] of edits.reverse()) {
      if (prev === undefined) map.delete(id);
      else map.set(id, prev);
      sync(id);
    }
    return new Set(edits.map(e => e[1]));
  }
  const toggle = (r, on) => step(set => set(switches, r.id, on === r.b.on ? undefined : on));
  const body = (r, useOld) => step(set => set(bodies, r.id, useOld ? true : undefined));
  const option = (r, key, value) => step(set => set(options, r.id, { ...options.get(r.id), [key]: value }));
  function place(r, marker, moving) {
    return step(set => {
      set(positions, r.id, marker);
      if (moving || moves.has(r.id)) {
        set(moves, r.id, marker);
        if (r.review) set(reviews, r.id, "move");
      }
    });
  }
  function decide(r, decision, marker = positions.get(r.id) || r.anchor) {
    return step(set => {
      if (r.review) set(reviews, r.id, decision);
      const prevToggle = reviewToggles.get(r.id);
      if (prevToggle && decision !== "toggle") {
        set(reviewToggles, r.id, undefined);
        set(switches, prevToggle.targetId, prevToggle.prevSwitch);
      }
      if (!decision) for (const target of r.targets || []) set(bodies, target.id, undefined);
      set(moves, r.id, decision === "move" ? marker : undefined);
    });
  }
  // 疑似合并「仅改候选开关」：一步切换目标候选条目开关并将当前核对项标为已处理，单步撤销或撤销决定同时还原。
  function decideToggleTarget(r, target, on) {
    return step(set => {
      if (r.review) set(reviews, r.id, "toggle");
      set(moves, r.id, undefined);
      if (target?.b) {
        const nextVal = on === target.b.on ? undefined : on;
        if (!reviewToggles.has(r.id)) set(reviewToggles, r.id, { targetId: target.id, prevSwitch: switches.get(target.id) });
        set(switches, target.id, nextVal);
      }
    });
  }
  function quick(rows, { same = true, moved = true, different = false } = {}) {
    return step(set => {
      for (const r of rows) {
        if (r.review || r.related) continue;
        if (r.toggle && (r.body ? different : same)) set(switches, r.id, r.a.on);
        if (moved && r.kind === "old" && r.a.record && r.anchor && !moves.has(r.id)) set(moves, r.id, positions.get(r.id) || r.anchor);
      }
    });
  }
  return { switches, bodies, moves, reviews, positions, options, undoStack, changed, undo, toggle, body, decide, decideToggleTarget, place, option, quick };
}

function presetDiffShape(r) {
  const source = detectShape(r.a.content), target = detectShape(r.b.content);
  if (!["wrap", "tagname"].includes(target.shape) || (source.shape === target.shape && source.varName === target.varName && source.scope === target.scope)) return null;
  return { target, content: buildContent(source.body || r.a.content, target, { label: target.label || r.b.name, extras: target.extras }) };
}

// 按原顺序把相同段落配成递增序列。Map 按字符串做散列和相等校验，不使用正文长度的平方空间。
// 同一算法在变动段内按词元复用。将连续的未变动和变动区间分别合并。
function* presetDiffRanges(a, b) {
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (start < endA && start < endB && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const pos = new Map(), tails = [];
  for (let j = start; j < endB; j++) {
    if (!pos.has(b[j])) pos.set(b[j], { list: [], n: 0 });
    pos.get(b[j]).list.push(j);
    if (!(j % 128)) yield;
  }
  for (let i = start; i < endA; i++) {
    if (!(i % 128)) yield;
    const p = pos.get(a[i]);
    if (!p || p.n === p.list.length) continue;
    const j = p.list[p.n++];
    let l = 0, h = tails.length;
    while (l < h) {
      const m = (l + h) >> 1;
      if (tails[m].j < j) l = m + 1;
      else h = m;
    }
    tails[l] = { i, j, prev: tails[l - 1] };
  }
  const matches = [];
  for (let t = tails[tails.length - 1]; t; t = t.prev) matches.push(t);
  const chunks = [];
  const push = (same, i, j, x, y) => {
    if (i === x && j === y) return;
    const last = chunks[chunks.length - 1];
    if (last && last.same === same) { last.x = x; last.y = y; }
    else chunks.push({ same, i, j, x, y });
  };
  push(true, 0, 0, start, start);
  let i = start, j = start;
  while (matches.length) {
    const m = matches.pop();
    push(false, i, j, m.i, m.j);
    push(true, m.i, m.j, m.i + 1, m.j + 1);
    i = m.i + 1;
    j = m.j + 1;
    if (!(matches.length % 128)) yield;
  }
  push(false, i, j, endA, endB);
  push(true, endA, endB, a.length, b.length);
  return chunks;
}
function* presetDiffWords(a, b) {
  if (a.length > 4000 || b.length > 4000 || !a || !b) return [[false, a, b]];
  const tokens = s => s.match(/[a-zA-Z0-9_]+|[ \t]+|[\s\S]/gu) || [];
  const left = tokens(a), right = tokens(b);
  const chunks = yield* presetDiffRanges(left, right);
  return chunks.map(c => [c.same, left.slice(c.i, c.x).join(""), right.slice(c.j, c.y).join("")]);
}

// 只在预览和确认时准备写入数据。引擎函数只接收副本，失败时不会留下半份改动。
function presetDiffPrepare(base, rows, state, options = state.options, preview = null) {
  const d = preview || new Draft(base.name, base.preset);
  if (!preview) {
    d.groups = clone(base.groups);
    d.keepEntryGrouping = base.keepEntryGrouping;
    d.cotManual = base.cotManual;
    d.groupGate = base.groupGate;
  }
  const switches = [[], []], moved = [];
  const prompts = d.promptMap();
  for (const r of rows) {
    if (!preview && state.switches.has(r.id)) switches[Number(state.switches.get(r.id))].push(r.b.id);
    if (state.bodies.has(r.id)) prompts.get(r.b.id).content = options.get(r.id)?.wrap ? presetDiffShape(r).content : r.a.content;
    if (state.moves.has(r.id)) moved.push(r);
  }
  switches.forEach((ids, i) => { if (ids.length) d.setEnabled(ids, !!i); });
  if (!moved.length) return { d, plans: [] };
  const taken = new Set();
  const plans = d.withReadIndex(() => {
    const analysis = analyze(d), targets = new Map();
    return moved.map(r => {
      const { where, gid } = presetDiffPoint(d, state.moves.get(r.id));
      const opt = options.get(r.id);
      const key = JSON.stringify([where, gid]);
      if (!targets.has(key)) targets.set(key, inferTarget(d, where, gid));
      const target = targets.get(key);
      const plan = planItem(r.a, target);
      const canWrap = ["wrap", "tagname"].includes(plan.want.shape) && plan.content !== r.a.content;
      const content = canWrap && opt?.wrap ? plan.content : r.a.content;
      const hook = planHook(d, where, gid, { name: r.name, content, label: plan.label }, { taken, analysis });
      const hookOn = hook.status === "hook" && (opt?.hook ?? !!r.a.record?.cot);
      if (hookOn && hook.varName) taken.add(hook.varName);
      return { r, where, gid, canWrap, target, content, hook, hookOn };
    });
  });
  return { d, plans };
}
function presetDiffPoint(d, m) {
  if (m.at === "end") return { where: { index: d.order.length }, gid: null };
  if (m.at === "before") return { where: { before: m.id }, gid: null };
  if (m.at === "gend" || m.at === "gstart") {
    const where = d.isEmptyGroup(m.gid) ? d.afterEmpty(m.gid) : m.at === "gend" ? { groupEnd: m.gid } : { groupStart: m.gid };
    return { where, gid: m.gid };
  }
  if (m.at === "top") return { where: { index: 0 }, gid: null };
  return { where: { after: m.id }, gid: m.at === "block" ? null : d.groupOf(m.id) };
}
function presetDiffApply({ d, plans }) {
  if (!plans.length) return d;
  const batches = new Map();
  for (const plan of plans) {
    const key = JSON.stringify([plan.where, plan.gid]);
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key).push(plan);
  }
  // 末尾先插，避免前面插入改变用下标表示的末尾。同一锚点一批写，保持旧版顺序。
  const batchesInOrder = [...batches.values()].sort((a, b) => insertionIndex(d, b[0].where) - insertionIndex(d, a[0].where));
  for (const batch of batchesInOrder) {
    const items = batch.map(({ r, hook, hookOn, content }) => ({
      prompt: { ...clone(r.a.p), content: hookOn ? contentWithHook(content, hook) : content }, enabled: r.a.on
    }));
    const ids = d.insertPrompts(items, batch[0].where, batch[0].gid);
    batch.forEach((p, i) => { p.insertedId = ids[i]; });
  }
  const ext = d.preset.extensions;
  if (!ext.presetAtelier || typeof ext.presetAtelier !== "object") ext.presetAtelier = {};
  const rec = ext.presetAtelier, live = new Set(d.order.map(o => o.identifier)), inserted = new Set(plans.map(p => p.insertedId));
  rec.stitched = (Array.isArray(rec.stitched) ? rec.stitched : []).filter(r => r && live.has(r.id) && !inserted.has(r.id));
  const chain = new Map();
  for (const { r, insertedId, hook, hookOn } of plans) {
    if (hookOn) {
      const h = { ...hook }, text = h.mode === "text";
      if (text) h.targetContent = d.prompt(h.cotId).content;
      const key = JSON.stringify([h.cotId, text, text ? h.needle : h.anchorVar]);
      if (chain.has(key)) h[text ? "needle" : "anchorVar"] = chain.get(key);
      const result = applyHook(d, h);
      if (!result.ok) throw new Error(result.error || "思维链接入失败，请重新核对");
      chain.set(key, text ? h.line.trim() : h.varName);
    }
    const cot = hook.status === "hook" ? hookOn : r.a.record?.cot;
    rec.stitched.push({ id: insertedId, at: Date.now(), ...(cot ? { cot: 1 } : {}) });
  }
  return d;
}
