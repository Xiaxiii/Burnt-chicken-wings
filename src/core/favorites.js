// 收藏条目核心逻辑：独立快照保存常用条目（如 CoT / 文风），支持跨预设缝合与 O(1) 列表匹配。
function favoriteFingerprint(name, content) {
  const body = String(content ?? "").trim();
  if (!body) return "";
  return `${String(name ?? "").trim()}\u0000${body}`;
}

function favoriteOriginKey(presetName, srcId) {
  const p = String(presetName ?? "").trim();
  const id = String(srcId ?? "").trim();
  return p && id ? `${p}\u0000${id}` : "";
}

function normalizeFavorite(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = String(raw.id || "").trim();
  if (!id) return null;
  const pos = raw.injection_position === 1 ? 1 : 0;
  return {
    id,
    name: String(raw.name ?? ""),
    content: String(raw.content ?? ""),
    role: ["system", "user", "assistant"].includes(raw.role) ? raw.role : "system",
    injection_position: pos,
    injection_depth: Number.isFinite(Number(raw.injection_depth)) ? Math.max(0, Math.floor(Number(raw.injection_depth))) : 4,
    injection_order: Number.isFinite(Number(raw.injection_order)) ? Math.floor(Number(raw.injection_order)) : 100,
    injection_trigger: Array.isArray(raw.injection_trigger) ? raw.injection_trigger.slice() : [],
    forbid_overrides: !!raw.forbid_overrides,
    fromPreset: String(raw.fromPreset ?? ""),
    srcId: String(raw.srcId ?? ""),
    at: Number(raw.at) || 0
  };
}

function normalizeFavoritesList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set(), out = [];
  for (const item of list) {
    const norm = normalizeFavorite(item);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

function buildFavoriteIndex(list) {
  const byOrigin = new Set(), byContent = new Set();
  for (const fav of list) {
    const ok = favoriteOriginKey(fav.fromPreset, fav.srcId);
    if (ok) byOrigin.add(ok);
    const fp = favoriteFingerprint(fav.name, fav.content);
    if (fp) byContent.add(fp);
  }
  return { byOrigin, byContent };
}

function isFavoriteEntry(index, presetName, id, prompt) {
  if (!index || !prompt || prompt.marker) return false;
  const ok = favoriteOriginKey(presetName, id);
  if (ok && index.byOrigin.has(ok)) return true;
  const fp = favoriteFingerprint(prompt.name || id, prompt.content);
  return !!(fp && index.byContent.has(fp));
}

function makeFavoriteFromPrompt(presetName, id, prompt, makeId) {
  if (!prompt || prompt.marker) return null;
  const rawId = typeof makeId === "function" ? makeId() : `fav_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return normalizeFavorite({
    id: rawId,
    name: prompt.name || id || "未命名条目",
    content: prompt.content || "",
    role: prompt.role || "system",
    injection_position: prompt.injection_position === 1 ? 1 : 0,
    injection_depth: prompt.injection_depth ?? 4,
    injection_order: prompt.injection_order ?? 100,
    injection_trigger: Array.isArray(prompt.injection_trigger) ? prompt.injection_trigger.slice() : [],
    forbid_overrides: !!prompt.forbid_overrides,
    fromPreset: String(presetName || ""),
    srcId: String(id || ""),
    at: Date.now()
  });
}

function favoriteToPrompt(fav) {
  return {
    name: fav.name || "未命名条目",
    content: fav.content || "",
    role: fav.role || "system",
    system_prompt: false,
    marker: false,
    injection_position: fav.injection_position === 1 ? 1 : 0,
    injection_depth: fav.injection_depth ?? 4,
    injection_order: fav.injection_order ?? 100,
    injection_trigger: Array.isArray(fav.injection_trigger) ? fav.injection_trigger.slice() : [],
    forbid_overrides: !!fav.forbid_overrides
  };
}

function addFavoritesToList(list, presetName, entries, makeId) {
  const base = normalizeFavoritesList(list);
  const idx = buildFavoriteIndex(base);
  const fresh = [];
  let skipped = 0;
  for (const entry of entries) {
    if (!entry?.prompt || entry.marker || entry.prompt.marker) continue;
    if (isFavoriteEntry(idx, presetName, entry.id, entry.prompt)) {
      skipped++;
      continue;
    }
    const item = makeFavoriteFromPrompt(presetName, entry.id, entry.prompt, makeId);
    if (!item) continue;
    fresh.push(item);
    const ok = favoriteOriginKey(item.fromPreset, item.srcId);
    if (ok) idx.byOrigin.add(ok);
    const fp = favoriteFingerprint(item.name, item.content);
    if (fp) idx.byContent.add(fp);
  }
  return { list: [...fresh, ...base], added: fresh.length, skipped };
}

function removeFavoritesFromList(list, presetName, entries) {
  const base = normalizeFavoritesList(list);
  const origins = new Set(), fps = new Set();
  for (const entry of entries) {
    if (!entry?.prompt || entry.marker || entry.prompt.marker) continue;
    const ok = favoriteOriginKey(presetName, entry.id);
    if (ok) origins.add(ok);
    const fp = favoriteFingerprint(entry.prompt.name || entry.id, entry.prompt.content);
    if (fp) fps.add(fp);
  }
  let removed = 0;
  const next = base.filter(fav => {
    const ok = favoriteOriginKey(fav.fromPreset, fav.srcId);
    const fp = favoriteFingerprint(fav.name, fav.content);
    const hit = (ok && origins.has(ok)) || (fp && fps.has(fp));
    if (hit) removed++;
    return !hit;
  });
  return { list: next, removed };
}
