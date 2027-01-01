// 2.8.0 余额记录：查询当前连接的余额，每次结果记在本浏览器（localStorage），据此算上一轮、近 24 / 48 小时用量。
// 支持：中转站（OneAPI / NewAPI 的 /dashboard/billing 接口）、OpenRouter、DeepSeek。
// 用量按相邻两次记录相减：有累计用量的用累计用量，只有余额的取余额下降部分，充值不计入。
// 2.11.12 all：正在「查全部站点」时，还没查完的连接（balIdent）；siteErr：查全部站点时失败的连接及原因
var BAL = { busy: false, err: "", listeners: new Set(), all: null, siteErr: new Map(),
  abort: null, batchExposureBlocked: false, batchExposureProbe: null, batchCorsOrigins: null };
var balCorsProxyOff = false;
var balRecCache = new Map();
const BAL_KEEP = 7 * 864e5;
const BAL_MAX = 400;
// 2.9.1 余额显示可关：关掉后连接页不显示余额、不自动查询
function balShown() {
  return settings().balanceShow !== false;
}
function balSupported(source) {
  return source === "custom" || source === "openrouter" || source === "deepseek";
}
// 一条连接一份记录：类型 + 网址 + 密钥编号。2.11.4 站点填了系统访问令牌时查的是账户余额，同一站点的各个密钥共用一份：类型 + 站点 + 用户 ID
function balIdent(live = liveConnection(), siteOpt = null) {
  const acct = balAcctOf(live, siteOpt);
  if (acct) return [live.source, balOrigin(live.url), `acct:${acct.uid || ""}`].join("\u0001");
  return [live.source, (live.url || "").replace(/\/+$/, ""), live.secretId || ""].join("\u0001");
}
function balOrigin(url) {
  try { return new URL(url).origin; } catch { return String(url || "").replace(/\/+$/, ""); }
}
// 2.11.4 账户余额：NewAPI / OneAPI 站点「个人设置」里生成的系统访问令牌，加上用户 ID。
// 2.11.6 令牌存进酒馆密钥库（与中转站密钥同类，标签注明「系统访问令牌」），站点上只记编号，换设备、换浏览器都能用。
// 酒馆版本较旧、没有密钥库时，仍只存在本浏览器（acct.localId）
function balAcctOf(live = liveConnection(), siteOpt = null) {
  if (live?.source !== "custom") return null;
  const site = siteOpt || balSiteOf(live);
  return site?.acct && (site.acct.secretId || balAcctLocal(site)) ? site.acct : null;
}
function balAcctLocal(site) {
  return site?.acct ? getLocalKey({ id: `${site.id}.acct`, localId: site.acct.localId || `${site.id}.acct` }) : null;
}
// { value } 拿到令牌全文；{ secretId } 只有密钥库编号（酒馆不让读回时，查询经酒馆后台转发，令牌不出酒馆）
// 三个 worker 共用首次权限探测。其余 worker 只等待权限结果，不共用密钥。
async function balReveal(source, id, signal) {
  if (!signal || getKeyCopy(id)) return revealSecret(source, id, { signal });
  if (!BAL.batchExposureProbe) {
    const first = revealSecret(source, id, { signal });
    BAL.batchExposureProbe = first.then((res) => {
      if (BAL.abort?.signal === signal) BAL.batchExposureBlocked = !!res.blocked;
    });
    return first;
  }
  await BAL.batchExposureProbe;
  if (signal.aborted) throw new Error("已取消");
  if (BAL.batchExposureBlocked) return { blocked: true };
  const res = await revealSecret(source, id, { signal });
  if (res.blocked && !signal.aborted) BAL.batchExposureBlocked = true;
  return res;
}
async function balAcctToken(site, signal = null) {
  const a = site?.acct;
  if (!a) return {};
  if (a.secretId) {
    const got = await balReveal("custom", a.secretId, signal);
    return got.value ? { value: got.value, secretId: a.secretId } : { secretId: a.secretId };
  }
  const v = balAcctLocal(site);
  return v ? { value: v } : {};
}
const balAcctLabel = (site) => `焦香鸡翅·${site.name || "站点"}·系统访问令牌`;
// token 为空：停用（删掉令牌）
async function balSetAcct(site, uid, token, { oldHostKey = null } = {}) {
  const old = site.acct;
  const prevHostKey = oldHostKey || old?.hostKey || hostSecretKeyFor(site.url);
  const localId = old?.localId || `${site.id}.acct`;
  uid = String(uid || "").trim();
  token = String(token || "").trim().replace(/^Bearer\s+/i, "");
  if (!token) {
    await deleteSecretQuiet(prevHostKey, old?.hostSecretId);
    if (old?.secretId) await dropKey("custom", old.secretId);
    setLocalKey(localId, null);
    delete site.acct;
    return true;
  }
  if (multiKeySupported()) {
    const secretId = await storeKey("custom", token, balAcctLabel(site));
    if (old?.secretId && old.secretId !== secretId) await dropKey("custom", old.secretId);
    setLocalKey(localId, null);
    const host = providerRequestsApi() && await storeHostKey(site.url, token, balAcctLabel(site));
    if (old?.hostSecretId && (old.hostSecretId !== host?.id || prevHostKey !== host?.hostKey)) {
      await deleteSecretQuiet(prevHostKey, old.hostSecretId);
    }
    site.acct = { uid, secretId };
    if (host?.id) Object.assign(site.acct, { hostSecretId: host.id, hostKey: host.hostKey });
    return true;
  }
  if (!setLocalKey(localId, token)) return false;
  site.acct = { uid, localId };
  return true;
}
// 2.11.6 以前只存在本浏览器的令牌，存进酒馆密钥库，别的设备就能用。返回存进去的个数
var balAcctUploading = null;
function balAcctUpload() {
  if (balAcctUploading) return balAcctUploading;
  balAcctUploading = (async () => {
    if (!multiKeySupported()) return 0;
    let n = 0;
    for (const site of settings().sites || []) {
      if (!site.acct || site.acct.secretId) continue;
      if (site.acct.tokenHostKey && site.acct.tokenHostKey !== hostSecretKeyFor(site.url)) continue;
      const token = balAcctLocal(site);
      if (!token) continue;
      try {
        if (await balSetAcct(site, site.acct.uid, token)) n++;
      } catch (e) {
        console.warn("[焦香鸡翅] 系统访问令牌存入密钥库失败", site.name, e);
      }
    }
    if (n) saveSettings();
    return n;
  })().finally(() => { balAcctUploading = null; });
  return balAcctUploading;
}
function balStoreKey(id) {
  return `presetAtelier:balance:${userHandle()}:${id}`;
}
function balRecords(live = liveConnection(), siteOpt = null) {
  try {
    const sk = balStoreKey(balIdent(live, siteOpt));
    const raw = localStorage.getItem(sk) || "";
    const hit = balRecCache.get(sk);
    if (hit && hit.raw === raw) return hit.list;
    const v = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(v) ? v : [];
    balRecCache.set(sk, { raw, list });
    return list;
  } catch {
    return [];
  }
}
function balSave(live, list, siteOpt = null) {
  const cut = Date.now() - BAL_KEEP;
  const keep = list.filter((r) => r.t >= cut).slice(-BAL_MAX);
  try {
    const sk = balStoreKey(balIdent(live, siteOpt));
    const raw = JSON.stringify(keep);
    localStorage.setItem(sk, raw);
    balRecCache.set(sk, { raw, list: keep });
  } catch {}
}
// 2.11.3 余额记录随站点导出、导入。site：{ source, url }；secretId：这把密钥在酒馆密钥库里的编号
function balRecordsOf(site, secretId) {
  return balRecords({ source: site.source, url: site.url, secretId: secretId || null });
}
// 并入另一份记录：同一时刻的只留一条。返回新增条数
function balMerge(site, secretId, add) {
  const ok = Array.isArray(add) ? add.filter((r) => r && typeof r === "object" && Number.isFinite(r.t)) : [];
  if (!ok.length) return 0;
  const live = { source: site.source, url: site.url, secretId: secretId || null };
  if (balAcctOf(live)) return 0;
  const have = balRecords(live), seen = new Set(have.map((r) => r.t));
  const fresh = ok.filter((r) => !seen.has(r.t));
  if (fresh.length) balSave(live, [...have, ...fresh].sort((a, b) => a.t - b.t));
  return fresh.length;
}
// 同一浏览器里旧版/同源扩展记下的余额记录：类型、网址相同，且密钥全文相同（按密钥编号向酒馆读回比对）
async function balFromJichi(source, url, keyText) {
  if (!keyText) return [];
  const prefixes = [`presetAtelier:balance:${userHandle()}:`, `mcdonalds:balance:${userHandle()}:`];
  const want = `${source}\u0001${String(url || "").replace(/\/+$/, "")}\u0001`;
  for (const prefix of prefixes) {
    let names = [];
    try { names = Object.keys(localStorage).filter((k) => k.startsWith(prefix + want)); } catch { continue; }
    for (const name of names) {
      const sid = name.slice((prefix + want).length);
      if (!sid) continue;
      const got = await revealSecret(source, sid).catch(() => ({}));
      if (got.value !== keyText) continue;
      try {
        const v = JSON.parse(localStorage.getItem(name) || "[]");
        if (Array.isArray(v) && v.length) return v;
      } catch {}
    }
  }
  return [];
}
function onBalance(fn) {
  BAL.listeners.add(fn);
  return () => BAL.listeners.delete(fn);
}
function balEmit(kind, meta = null) {
  for (const fn of BAL.listeners) {
    try { fn(kind, meta); } catch {}
  }
}
// 站点某个密钥只存在本浏览器里时的全文（旧版酒馆没有密钥库）
function balLocalKey(site, k = siteKey(site)) {
  return k && (k.localKey || k.legacyKey) ? getLocalKey({ id: site.id, localId: k.localId, legacyKey: k.legacyKey }) : null;
}
// 当前连接的密钥全文：使用中的站点记在本浏览器的优先，其次酒馆密钥库
async function balKey(live) {
  const active = settings().sites.find((x) => x.id === settings().activeSiteId);
  if (active && active.source === live.source && (live.source !== "custom" || (active.url || "") === (live.url || ""))) {
    const v = balLocalKey(active);
    if (v) return { value: v };
  }
  if (!live.secretId) return {};
  return revealSecret(live.source, live.secretId);
}
// 2.8.8 浏览器拦下（跨域）时，中转站经酒馆后台查询：借用酒馆拉取模型列表的接口（/status），
// 网址末尾加「#」，酒馆拼上的「/models」落在 # 之后不发出，请求的就是余额接口本身；secret_id 指定用当前连接的密钥。
// 酒馆收到站点的非 2xx 时只回 { error: true }，看不到状态码，按「站点返回错误」处理。返回 null 表示这条路走不通
async function balViaST(url, live, headers = null, signal = null, ms = 15000) {
  // 2.11.12 查的不是当前连接（live.site）又没有密钥库编号时，酒馆会用当前连接的密钥，不能发给别的站点；附加请求头自带令牌时除外
  if (live.site && !live.secretId && !/^Authorization:/im.test(headers || "")) return null;
  let r;
  try {
    r = await fetchWithTimeout(stUrl("api/backends/chat-completions/status"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...ctx().getRequestHeaders?.() || {} },
      body: JSON.stringify({ chat_completion_source: "custom", custom_url: `${url}#`, custom_include_headers: headers || undefined, ...live.secretId ? { secret_id: live.secretId } : {} }),
      cache: "no-store"
    }, ms, signal, readSiteJson);
  } catch (e) {
    if (signal?.aborted) throw e;
    return { netError: true, message: e?.message || String(e) };
  }
  if (!r.ok) return { httpError: true, status: r.status, detail: r.detail || "" };
  const d = r.data;
  if (!d || d.error === true) return { failed: true };
  return { data: d };
}
function balViaError(via) {
  if (via?.httpError) return `酒馆转发返回 HTTP ${via.status}${via.detail ? "：" + via.detail : ""}`;
  if (via?.netError) return "酒馆转发失败：" + via.message;
  if (via?.failed) return "站点拒绝了查询（经酒馆转发），请核对系统访问令牌和用户 ID";
  return "";
}
async function providerRequestJson(url, { headers, signal, ms = 15000 } = {}) {
  // 认证由酒馆按主机添加，调用方只允许传入这两种头。
  const safe = { Accept: "application/json" };
  if (headers?.["New-Api-User"]) safe["New-Api-User"] = headers["New-Api-User"];
  try {
    return await withRequestTimeout(ms, signal, async (child) => {
      const res = await providerRequestsApi().send({ url, method: "GET", headers: safe, signal: child });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch {}
      return { reached: true, ok: res.ok, status: res.status, data, text: text.slice(0, 200) };
    });
  } catch (error) {
    if (signal?.aborted) throw new Error("已取消");
    return { reached: false, error };
  }
}
const balProviderUrls = {
  openrouter: "https://openrouter.ai/api/v1/credits",
  deepseek: "https://api.deepseek.com/user/balance"
};
// 先直接请求；浏览器拦下（跨域）时，中转站经酒馆后台查询，其他再试酒馆的转发（config.yaml 打开 enableCorsProxy 才有）
const balCorsError = "请求被浏览器拦截（站点不允许跨域）；可在酒馆 config.yaml 打开 enableCorsProxy 后重试";
function balBudget(signal, deadline, ms) {
  if (signal?.aborted) throw new Error("已取消");
  const left = deadline - Date.now();
  if (left <= 0) throw new Error("查询超时");
  return Math.min(ms, left);
}
async function balFetch(url, key, live = null, signal = null, route = {}) {
  const budget = (ms) => balBudget(signal, route.deadline ?? Infinity, ms);
  const origin = balOrigin(url);
  const cors = signal && signal === BAL.abort?.signal ? BAL.batchCorsOrigins : null;
  const opt = { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, cache: "no-store" };
  let r, viaError = "";
  const skipDirect = live?.source === "custom" && !route.direct && cors?.has(origin);
  const direct = async () => {
    const ms = budget(6000);
    try {
      const response = await fetchWithTimeout(url, opt, ms, signal, readSiteJson);
      route.direct = true;
      return response;
    } catch (e) {
      if (signal?.aborted) throw e;
      route.direct = false;
      cors?.add(origin);
    }
  };
  if (key && !skipDirect) r = await direct();
  if (!r && url === balProviderUrls[live?.source] && providerRequestsApi()?.hasKey?.(url)) {
    const pr = await providerRequestJson(url, { signal, ms: budget(15000) });
    if (pr.reached) r = pr;
    else viaError = "酒馆官方转发失败：" + (pr.error?.message || String(pr.error));
  }
  if (!r && live?.source === "custom") {
    const via = await balViaST(url, live, null, signal, budget(15000));
    viaError = balViaError(via);
    if (via?.data) return via.data;
    if (via?.failed) {
      // 同源的不同密钥可能有不同权限。转发失败时给尚未直连的分组一次机会。
      if (skipDirect && key && route.direct == null) r = await direct();
      if (!r) throw new Error("站点返回错误（经酒馆转发）");
    }
  }
  if (!r) {
    if (!key) throw new Error(viaError || (live?.site ? "取不到这个站点的密钥" : "取不到当前连接的密钥"));
    if (balCorsProxyOff) throw new Error(viaError || balCorsError);
    const ms = budget(8000);
    try {
      r = await fetchWithTimeout(stUrl("proxy/" + url), opt, ms, signal, readSiteJson);
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new Error(viaError || "请求被浏览器拦截（站点不允许跨域）");
    }
    if (r.status === 404) {
      balCorsProxyOff = true;
      throw new Error(viaError || balCorsError);
    }
  }
  if (r.status === 401 || r.status === 403) throw new Error("密钥无效或无权查询余额");
  if (!r.ok) throw new Error(`站点返回 ${r.status}`);
  const d = r.data;
  if (!d) throw new Error("站点返回的不是余额数据");
  return d;
}
const balNum = (v) => typeof v === "number" && isFinite(v) ? v : typeof v === "string" && v.trim() && isFinite(+v) ? +v : null;
// 中转站：/v1/dashboard/billing/subscription 给额度上限，/v1/dashboard/billing/usage 给累计用量（单位：美分）
async function balRelay(base, key, live = null, signal = null) {
  const deadline = Date.now() + 15000;
  const route = { deadline };
  const get = (url) => balFetch(url, key, live, signal, route);
  const u = new URL(base);
  const path = u.pathname.replace(/\/+$/, "");
  const roots = [...new Set([u.origin + path, u.origin + "/v1", u.origin])];
  let lastErr = null;
  for (const root of roots) {
    try {
      const sub = await get(`${root}/dashboard/billing/subscription`);
      const hard = balNum(sub.hard_limit_usd ?? sub.system_hard_limit_usd);
      if (hard == null) throw new Error("站点没有余额接口");
      const end = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
      const start = new Date(Date.now() - 99 * 864e5).toISOString().slice(0, 10);
      let used = null;
      try {
        const us = await get(`${root}/dashboard/billing/usage?start_date=${start}&end_date=${end}`);
        const cents = balNum(us.total_usage);
        if (cents != null) used = cents / 100;
      } catch { balBudget(signal, deadline, 0); }
      // 不限额度的令牌，上限是一个极大的数
      if (hard >= 1e7) return { bal: null, used, cur: "$", unlimited: true };
      return { bal: used != null ? hard - used : hard, used, cur: "$" };
    } catch (e) {
      lastErr = e;
      // 一个地址被拦截（如该路径 404 时不带跨域头），其余地址照样试
      balBudget(signal, deadline, 0);
      if (/无效/.test(e.message) || /经酒馆转发/.test(e.message) && (root.includes("/v1") || root === u.origin)) break;
    }
  }
  // 2.9.3 没有 /dashboard/billing 的 NewAPI 站点：再试令牌用量接口 /api/usage/token（额度单位按站点的 quota_per_unit 折算，默认 500000 = $1）
  try {
    const d = (await get(`${u.origin}/api/usage/token`))?.data;
    const left = balNum(d?.total_available), spent = balNum(d?.total_used);
    if (left != null || d?.unlimited_quota) {
      let per = 5e5;
      try { per = balNum((await get(`${u.origin}/api/status`))?.data?.quota_per_unit) || per; } catch { balBudget(signal, deadline, 0); }
      const used = spent != null ? spent / per : null;
      if (d.unlimited_quota) return { bal: null, used, cur: "$", unlimited: true };
      return { bal: left / per, used, cur: "$" };
    }
  } catch { balBudget(signal, deadline, 0); }
  // Sub2API：钱包、密钥配额及订阅均通过普通 API Key 查询。
  try {
    const raw = await get(`${u.origin}/v1/usage`);
    const d = raw?.data && typeof raw.data === "object" && raw.remaining == null && raw.balance == null ? raw.data : raw;
    if (d?.isValid === false) throw new Error("密钥已失效或已停用");
    if (d && typeof d === "object" && (d.remaining != null || d.balance != null || d.quota || d.subscription || d.usage?.total || d.mode === "unrestricted" || d.mode === "quota_limited")) {
      const unit = String(d.unit || d.quota?.unit || "").toUpperCase();
      const cur = unit === "CNY" || unit === "RMB" ? "¥" : "$";
      const bal = balNum(d.remaining ?? d.balance ?? d.quota?.remaining);
      const used = balNum(d.quota?.used ?? d.usage?.total?.actual_cost ?? d.usage?.total?.cost ?? d.subscription?.monthly_usage_usd ?? d.subscription?.daily_usage_usd);
      if (bal != null) return { bal, used, cur };
      if (d.rate_limits || used != null) return { bal: null, used, cur, unlimited: true };
    }
  } catch (e) {
    if (/无效|已失效|停用/.test(e.message)) throw e;
    balBudget(signal, deadline, 0);
  }
  if (/经酒馆转发/.test(lastErr?.message || "")) throw new Error(key ? "浏览器拦截了直接请求（站点不允许跨域），经酒馆转发也未查到余额" : "经酒馆转发查询，站点未返回余额");
  throw lastErr && !/站点返回 404/.test(lastErr.message) ? lastErr : new Error("站点没有余额接口（仅支持 OneAPI / NewAPI / Sub2API 类中转站）");
}
async function balQueryRaw(live, key, signal) {
  if (live.source === "openrouter") {
    const d = (await balFetch(balProviderUrls.openrouter, key, live, signal)).data || {};
    const total = balNum(d.total_credits);
    const used = balNum(d.total_usage);
    if (total == null) throw new Error("OpenRouter 没有返回余额");
    return { bal: total - (used || 0), used, cur: "$" };
  }
  if (live.source === "deepseek") {
    const d = await balFetch(balProviderUrls.deepseek, key, live, signal);
    const info = (d.balance_infos || []).find((x) => x.currency === "CNY") || (d.balance_infos || [])[0];
    const bal = balNum(info?.total_balance);
    if (bal == null) throw new Error("DeepSeek 没有返回余额");
    return { bal, used: null, cur: info.currency === "USD" ? "$" : "¥" };
  }
  if (live.source === "custom") {
    if (!live.url) throw new Error(live.site ? "站点没有网址" : "当前连接没有网址");
    return balRelay(live.url, key, live, signal);
  }
  throw new Error("此连接类型没有余额接口");
}
// 2.11.4 账户余额：/api/user/self 给剩余额度 quota、已用额度 used_quota；/api/status 给换算单位（quota_per_unit，默认 500000 = $1）。
async function balAccount(live, acct, tok, signal = null, siteOpt = null) {
  const cors = signal && signal === BAL.abort?.signal ? BAL.batchCorsOrigins : null;
  const origin = balOrigin(live.url);
  const api = providerRequestsApi();
  const site = siteOpt || balSiteOf(live);
  if (signal?.aborted) throw new Error("已取消");
  const tokenHost = acct.tokenHostKey || acct.hostKey;
  if (tokenHost && tokenHost !== hostSecretKeyFor(live.url)) throw new Error("站点域名已更改，请在「账户设置」重新填写系统访问令牌");
  if (api && !acct.hostSecretId && tok.value && site) {
    const host = await storeHostKey(live.url, tok.value, balAcctLabel(site));
    if (host?.id) {
      Object.assign(acct, { hostSecretId: host.id, hostKey: host.hostKey });
      saveSettings();
    }
  }
  const hint = api && !acct.hostSecretId && !tok.value ? "；可在「账户设置」重新粘贴一次系统访问令牌以启用酒馆官方转发" : "";
  const uidHead = acct.uid ? { "New-Api-User": String(acct.uid) } : {};
  const get = async (path, headers, viaHeaders = headers) => {
    const url = origin + path;
    const user = path.startsWith("/api/user/");
    const canSend = !user || !!tok.value;
    const options = { headers: { Accept: "application/json", ...headers }, cache: "no-store" };
    const failures = [];
    const accountData = (r) => {
      if (!r.ok) {
        const msg = r.data?.message || r.data?.error?.message || r.text || r.detail;
        const reason = [401, 403].includes(r.status) ? "，请核对系统访问令牌和用户 ID" : "";
        throw new Error(`站点返回 HTTP ${r.status}${reason}${msg ? "：" + String(msg).slice(0, 200) : ""}`);
      }
      if (!r.data) throw new Error("站点返回的不是账户数据");
      return r.data;
    };
    const entries = mods.secrets?.secret_state?.[acct.hostKey];
    if (api && acct.hostSecretId && acct.hostKey === hostSecretKeyFor(url)
        && Array.isArray(entries) && entries.some((e) => e.active && e.id === acct.hostSecretId)) {
      const pr = await providerRequestJson(url, { headers: user ? uidHead : {}, signal });
      if (pr.reached) return accountData(pr);
      failures.push("官方转发失败：" + (pr.error?.message || String(pr.error)));
    }
    if (canSend && !cors?.has(origin)) {
      let direct;
      try {
        direct = await fetchWithTimeout(url, options, 8000, signal, readSiteJson);
      } catch (e) {
        if (signal?.aborted) throw e;
        cors?.add(origin);
        failures.push("直连失败：" + e.message);
      }
      if (direct) return accountData(direct);
    }
    // 酒馆按编号取出令牌时只附加用户 ID。
    const yaml = Object.entries(viaHeaders).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n");
    const via = await balViaST(url, user && tok.secretId ? { ...live, secretId: tok.secretId } : live, yaml || "{}", signal);
    if (via?.data) return via.data;
    failures.unshift(balViaError(via) || "酒馆转发缺少密钥编号");
    if (canSend && !balCorsProxyOff) {
      try {
        const proxy = await fetchWithTimeout(stUrl("proxy/" + url), options, 8000, signal, readSiteJson);
        if (proxy.status === 404) balCorsProxyOff = true;
        else return accountData(proxy);
      } catch (e) {
        if (signal?.aborted) throw e;
        failures.push("代理失败：" + e.message);
      }
    }
    throw new Error(failures.join("；") + hint);
  };
  if (!tok.value && !tok.secretId && !acct.hostSecretId) throw new Error("没有系统访问令牌，请在「账户查询设置」中重新填写" + hint);
  const auth = tok.value ? { Authorization: `Bearer ${tok.value}`, ...uidHead } : uidHead;
  const self = await get("/api/user/self", auth, tok.secretId ? uidHead : auth);
  if (self?.success === false) throw new Error(self.message ? `站点：${self.message}` : "系统访问令牌或用户 ID 不对");
  const q = balNum(self?.data?.quota), u = balNum(self?.data?.used_quota);
  if (q == null) throw new Error("站点没有返回账户额度");
  let st = {};
  try { st = (await get("/api/status", {}))?.data || {}; } catch (e) { if (signal?.aborted) throw e; }
  const per = balNum(st.quota_per_unit) || 5e5;
  const rate = st.quota_display_type === "CNY" ? balNum(st.usd_exchange_rate) : null;
  const k = rate || 1;
  const n = (v) => Math.round(v / per * k * 1e6) / 1e6;
  return { bal: n(q), used: u != null ? n(u) : null, cur: rate ? "¥" : "$", acct: true };
}
// 查一条连接并记下，失败时抛出。getKey：取密钥全文，返回 { value } / { blocked } / {}
async function balRun(live, getKey, gen = false, { signal = null, site: siteOpt = null } = {}) {
  const acct = balAcctOf(live, siteOpt);
  let r;
  if (acct) r = await balAccount(live, acct, await balAcctToken(siteOpt || balSiteOf(live), signal), signal, siteOpt);
  else {
    const k = await getKey();
    const providerUrl = balProviderUrls[live.source];
    const canRelay = live.source === "custom" && (!live.site || live.secretId);
    if (!k.value && !canRelay && !(providerUrl && providerRequestsApi()?.hasKey?.(providerUrl))) {
      if (k.blocked) throw new Error("酒馆不允许读取密钥（config.yaml 中 allowKeysExposure 为 false）");
      throw new Error(!live.site ? "取不到当前连接的密钥" : live.secretId ? "取不到这个站点的密钥" : "没有保存密钥，点站点名填写");
    }
    r = await balQueryRaw(live, k.value || null, signal);
  }
  if (signal?.aborted) throw new Error("已取消");
  const list = balRecords(live, siteOpt);
  const rec = { t: Date.now(), bal: r.bal, used: r.used, cur: r.cur, gen: gen || undefined, unl: r.unlimited || undefined, acct: r.acct || undefined };
  balSave(live, [...list, rec], siteOpt);
  balDeductManual(live, list.at(-1), rec, siteOpt);
  BAL.siteErr.delete(balIdent(live, siteOpt));
  return r;
}
// 查一次并记下。gen：生成结束后自动查的（用于「上一轮」）
async function balanceQuery({ gen = false, quiet = false } = {}) {
  const live = liveConnection();
  if (!balSupported(live.source) || BAL.busy) return null;
  BAL.busy = true;
  // 2.9.1 报错记在查询的那条连接上：换站点后不再显示上一个站点的报错
  BAL.err = "";
  BAL.errFor = balIdent(live);
  balEmit();
  try {
    return await balRun(live, () => balKey(live), gen);
  } catch (e) {
    BAL.err = e.message || String(e);
    if (!quiet) console.warn("[焦香鸡翅] 查询余额失败", e);
    return null;
  } finally {
    BAL.busy = false;
    balEmit();
  }
}
// 2.11.12 一键查询全部站点：每个站点（多密钥站点的每个分组）当作一条连接来查，不必先切换过去。
// 填了系统访问令牌的站点查一次账户余额，各分组共用。结果照常记下，站点列表、当前连接的余额跟着更新
function balLiveOf(site, k = siteKey(site)) {
  return { source: site.source, url: site.url || "", secretId: k?.secretId || null, site: true };
}
function balTargets(sites = settings().sites || []) {
  const out = [], seen = new Set();
  for (const site of sites) {
    if (!balSupported(site.source)) continue;
    for (const k of siteMulti(site) ? site.keys : [site]) {
      const live = balLiveOf(site, k);
      const id = balIdent(live, site);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ site, k, live, id, name: siteMulti(site) && !balAcctOf(live, site) ? `${site.name}·${keyName(site, k)}` : site.name });
    }
  }
  return out;
}
// 站点某个密钥在「查全部站点」中的状态：{ busy, err }
function balSiteState(site, k = siteKey(site)) {
  const id = balIdent(balLiveOf(site, k), site);
  return { busy: !!BAL.all?.has(id), err: BAL.siteErr.get(id) || "" };
}
function balFinishBatch(aborted) {
  BAL.all = null;
  BAL.abort = null;
  BAL.batchExposureBlocked = false;
  BAL.batchExposureProbe = null;
  BAL.batchCorsOrigins = null;
  balEmit("all", { done: true, aborted });
}
function balStopAll() {
  if (!BAL.abort) return false;
  BAL.abort.abort();
  balFinishBatch(true);
  return true;
}
// 保存单站也可能触发查询，共用在途批次，过滤已经在查的目标。
async function balQueryTargets(list) {
  list = list.filter((t) => !BAL.all?.has(t.id));
  const bad = [];
  let ok = 0, i = 0;
  if (!BAL.abort) {
    BAL.abort = new AbortController();
    BAL.all = new Set();
    BAL.batchExposureBlocked = false;
    BAL.batchCorsOrigins = new Set();
  }
  const batchAbort = BAL.abort;
  const signal = batchAbort.signal;
  for (const t of list) { BAL.all.add(t.id); BAL.siteErr.delete(t.id); }
  balEmit("all", { start: true });
  const cur = balIdent();
  const worker = async () => {
    while (!signal.aborted && i < list.length) {
      const t = list[i++];
      const until = Date.now() + 5000;
      while (!signal.aborted && typeof isModelFetchBusy === "function" && isModelFetchBusy() && Date.now() < until) {
        await sleep(150);
      }
      if (signal.aborted) break;
      try {
        await balRun(t.live, async () => {
          const v = balLocalKey(t.site, t.k);
          return v ? { value: v } : t.k.secretId ? balReveal(t.site.source, t.k.secretId, signal) : {};
        }, false, { signal, site: t.site });
        if (signal.aborted) break;
        ok++;
        if (t.id === cur && BAL.errFor === cur) BAL.err = "";
      } catch (e) {
        if (signal.aborted) break;
        const why = e.message || String(e);
        BAL.siteErr.set(t.id, why);
        bad.push({ name: t.name, why });
      } finally {
        if (batchAbort === BAL.abort) {
          BAL.all.delete(t.id);
          balEmit("all", { siteId: t.site.id, id: t.id });
        }
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(3, list.length) }, worker));
  } finally {
    if (batchAbort === BAL.abort && !BAL.all.size) balFinishBatch(false);
  }
  return { sites: new Set(list.map((x) => x.site.id)).size, ok, bad, aborted: signal.aborted };
}
async function balQueryAll() {
  if (BAL.all) return null;
  BAL.siteErr = new Map();
  return balQueryTargets(balTargets());
}
function balQuerySite(site) {
  return balQueryTargets(balTargets([site]));
}
// 2.8.5 手填余额：接口查不到账户余额（如不限额度的令牌）时，在站点上记下余额；
// 之后每次查询到的用量从中扣除（同一站点的各个密钥共用这份余额）。只扣填写之后的用量
function balSiteOf(live = liveConnection()) {
  const url = (live.url || "").replace(/\/+$/, "");
  return settings().sites.find((x) => x.source === live.source && (live.source !== "custom" || (x.url || "").replace(/\/+$/, "") === url)) || null;
}
function balDeductManual(live, prev, rec, siteOpt) {
  const mb = (siteOpt || balSiteOf(live))?.manualBalance;
  if (!mb || !prev || prev.t < mb.at || rec.acct) return;
  const spent = balSpent(prev, rec);
  if (!(spent > 0)) return;
  mb.amount = Math.round((mb.amount - spent) * 1e4) / 1e4;
  saveSettings();
}
// 「50」「$50.5」「¥1,200」「30 元」「-1.2」→ { amount, cur }；格式不对返回 null
function balParseAmount(text) {
  const t = String(text || "").trim().replace(/[,，\s]/g, "").replace(/^[−–]/, "-");
  const m = /^(-)?([$¥￥]|US\$)?(-)?(\d+(?:\.\d+)?)(元|块|CNY|RMB|USD|美元|刀)?$/i.exec(t);
  if (!m) return null;
  const yuan = /[¥￥]/.test(m[2] || "") || /元|块|CNY|RMB/i.test(m[5] || "");
  return { amount: (m[1] || m[3] ? -1 : 1) * Number(m[4]), cur: yuan ? "¥" : "$" };
}
function balSetManual(site, text) {
  if (!String(text || "").trim()) { delete site.manualBalance; saveSettings(); balEmit(); return true; }
  const p = balParseAmount(text);
  if (!p) return false;
  site.manualBalance = { amount: p.amount, cur: p.cur, at: Date.now() };
  saveSettings();
  balEmit();
  return true;
}
// 站点列表里显示的余额：手填的优先，其次这个站点（当前密钥，或传入的分组 k）最近一次查到的余额
function balSiteText(site, k = siteKey(site)) {
  const rec = balRecords(balLiveOf(site, k), site).at(-1);
  // 2.11.4 查得到账户余额时，以查到的为准
  if (rec?.acct && rec.bal != null) return fmtMoney(rec.bal, rec.cur);
  const mb = site.manualBalance;
  if (mb) return fmtMoney(mb.amount, mb.cur);
  if (!rec) return "";
  return rec.unl ? "不限额度" : rec.bal != null ? fmtMoney(rec.bal, rec.cur) : "";
}
// 两次记录之间的用量
function balSpent(a, b) {
  if (a.used != null && b.used != null) return Math.max(0, b.used - a.used);
  if (a.bal != null && b.bal != null) return Math.max(0, a.bal - b.bal);
  return 0;
}
function balWindow(list, ms, now = Date.now()) {
  const from = now - ms;
  let sum = 0;
  let pairs = 0;
  for (let i = 1; i < list.length; i++) {
    if (list[i].t < from) continue;
    // 窗口起点之前的最后一条也参与，算跨过起点的那一段
    sum += balSpent(list[i - 1], list[i]);
    pairs++;
  }
  const since = list.find((r) => r.t >= from) || null;
  const covered = list.some((r) => r.t <= from);
  return { sum, pairs, since: covered ? null : since?.t || null };
}
function balanceSummary(live = liveConnection()) {
  const list = balRecords(live);
  const now = Date.now();
  const lastRec = list[list.length - 1] || null;
  const prev = list[list.length - 2] || null;
  const mb = balSiteOf(live)?.manualBalance || null;
  return {
    manual: mb ? { amount: mb.amount, cur: mb.cur } : null,
    site: balSiteOf(live),
    supported: balSupported(live.source),
    busy: BAL.busy,
    err: BAL.errFor === balIdent(live) ? BAL.err : "",
    last: lastRec,
    round: lastRec && prev ? { v: balSpent(prev, lastRec), gen: !!lastRec.gen } : null,
    d1: balWindow(list, 864e5, now),
    d2: balWindow(list, 2 * 864e5, now),
    count: list.length
  };
}
function balClear(live = liveConnection()) {
  try {
    const sk = balStoreKey(balIdent(live));
    localStorage.removeItem(sk);
    balRecCache.delete(sk);
  } catch {}
  BAL.err = "";
  balEmit();
}
function fmtMoney(v, cur = "$") {
  if (v == null || !isFinite(v)) return "—";
  const a = Math.abs(v);
  const digits = a === 0 ? 2 : a < 0.01 ? 4 : a < 1 ? 3 : 2;
  return `${v < 0 ? "−" : ""}${cur}${a.toFixed(digits)}`;
}
// 生成结束后自动查（设置里打开时）；10 秒内不重复
function bindBalanceWatch(on, et2) {
  const uploadTimer = setTimeout(() => balAcctUpload().catch(() => {}), 3e3);
  let queryTimer;
  if (typeof cleanups !== "undefined") cleanups.push(() => {
    clearTimeout(uploadTimer);
    clearTimeout(queryTimer);
    balStopAll();
    balRecCache.clear();
  });
  on(et2.GENERATION_ENDED, () => {
    if (!settings().balanceAuto || !balShown()) return;
    if (Date.now() - (balRecords().at(-1)?.t || 0) < 1e4) return;
    clearTimeout(queryTimer);
    queryTimer = setTimeout(() => balanceQuery({ gen: true, quiet: true }), 1500);
  });
}
