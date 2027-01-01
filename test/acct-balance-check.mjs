// 2.11.4 账户余额：中转站的密钥不限额度时，用站点「个人设置」中的用户 ID 和系统访问令牌查整个账户的余额（/api/user/self）。
// 先构建并在仓库根目录运行 8765 静态服务。用法：PW_CHROME=/usr/bin/chromium node test/acct-balance-check.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
const errors = [];
const ok = (m) => console.log('✓', m);
const cors = { 'access-control-allow-origin': '*' };
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://example.com/v1/dashboard/billing/subscription', (r) => r.fulfill({ json: { hard_limit_usd: 1e8 }, headers: cors }));
  await page.route('https://example.com/v1/dashboard/billing/usage**', (r) => r.fulfill({ json: { total_usage: 500 }, headers: cors }));
  // 酒馆密钥库读回：exposure 为 false 时拒绝（模拟换了设备、本浏览器没有留底）
  let exposure = true;
  await page.route('**/api/secrets/find', (r) => exposure ? r.fulfill({ json: { value: 'sk-acct-test' } }) : r.fulfill({ status: 403, body: '' }));
  await page.route('https://example.com/api/status', (r) => r.fulfill({ json: { success: true, data: { quota_per_unit: 500000, quota_display_type: 'USD' } }, headers: cors }));
  // 站点账户：剩余 41190000、已用 11145000（按 500000 = $1 折算为 $82.38、$22.29）
  const seen = [];
  let self = { quota: 41190000, used_quota: 11145000 }, blockDirect = false, reject = false;
  await page.route('https://example.com/api/user/self', (r) => {
    if (blockDirect) return r.abort();
    seen.push(r.request().headers());
    r.fulfill({ json: reject ? { success: false, message: '无权进行此操作，access token 无效' } : { success: true, data: self }, headers: cors });
  });
  // 跨域被拦时经酒馆后台转发：令牌和用户 ID 写在附加请求头里
  const via = [];
  await page.route('**/api/backends/chat-completions/status', (r) => {
    const b = r.request().postDataJSON();
    via.push(b);
    if (b.custom_url === 'https://relay.example/v1/usage#') return r.fulfill({ json: wallet });
    if (b.custom_url === 'https://example.com/api/user/self#') return r.fulfill({ json: { success: true, data: self } });
    r.fulfill({ json: { error: true } });
  });
  await page.addInitScript(() => {
    if (window !== top) return;
    const original = window.fetch.bind(window);
    window.intercepted = 0;
    window.fetch = (url, opts) => {
      if (/example\.com|chat-completions|secrets\//.test(String(url))) window.intercepted++;
      return original(url, opts);
    };
  });
  // 只在测试响应中暴露探测入口，验证实际直连和酒馆转发路径。
  await page.route(/\/index\.js\?\d+$/, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: await response.text() + '\nwindow.testRelay = balRelay;' });
  });
  await page.goto('http://127.0.0.1:8765/test/site/index.html');
  await page.waitForFunction(() => window.__presetAtelier?.open);
  const wallet = { remaining: 49.58, usage: { total: { actual_cost: 1.25 } } };
  let usage = wallet, blocked = false;
  const probes = [];
  await page.route('https://relay.example/**', route => {
    const request = route.request();
    probes.push([new URL(request.url()).pathname, request.method(), request.headers().authorization]);
    if (blocked) return route.abort();
    if (!request.url().endsWith('/v1/usage')) return route.fulfill({ status: 404, headers: cors });
    return route.fulfill({ json: usage, headers: cors });
  });
  const relay = () => page.evaluate(() => window.testRelay('https://relay.example/v1', 'sk-test', { source: 'custom', secretId: 'relay-key' }));
  const result = { bal: 49.58, used: 1.25, cur: '$' };
  assert.deepEqual(await relay(), result);
  assert.deepEqual(probes.map(p => p[0]), ['/v1/dashboard/billing/subscription', '/dashboard/billing/subscription', '/api/usage/token', '/v1/usage']);
  assert.deepEqual(probes.at(-1), ['/v1/usage', 'GET', 'Bearer sk-test']);
  usage = { data: { mode: 'quota_limited', quota: { remaining: '0', used: '16.5', unit: 'rmb' } } };
  assert.deepEqual(await relay(), { bal: 0, used: 16.5, cur: '¥' });
  usage = { subscription: { monthly_usage_usd: 8, daily_usage_usd: 2 } };
  assert.deepEqual(await relay(), { bal: null, used: 8, cur: '$', unlimited: true });
  usage = { mode: 'unrestricted', rate_limits: {} };
  assert.deepEqual(await relay(), { bal: null, used: null, cur: '$', unlimited: true });
  usage = { data: { isValid: false, remaining: 5 } };
  await assert.rejects(relay(), /密钥已失效或已停用/);
  usage = { unrelated: true };
  await assert.rejects(relay(), /OneAPI \/ NewAPI \/ Sub2API/);
  blocked = true;
  assert.deepEqual(await relay(), result);
  assert.equal(via.at(-1).custom_url, 'https://relay.example/v1/usage#');
  assert.equal(via.at(-1).secret_id, 'relay-key');
  via.length = 0;
  ok('Sub2API 钱包、配额、订阅、不限额、失效密钥、未知响应和酒馆跨域转发');
  await page.evaluate(async () => {
    const sec = await import('/test/site/scripts/secrets.js');
    sec.secret_state.api_key_custom.push({ id: 'k1', value: 'est', active: true });
    // s2：旧版本填的令牌只在本浏览器里，打开后应存进酒馆密钥库
    localStorage.setItem('presetAtelier:key:default-user:s2.acct', 'tok-old');
    window.SillyTavern.getContext().extensionSettings.presetAtelier = { sites: [
      { id: 's1', name: '月栖', source: 'custom', url: 'https://example.com/v1', model: 'claude-x', models: [], secretId: 'k1', keyMask: 'sk-…1' },
      { id: 's2', name: '梧桐', source: 'custom', url: 'https://wt.example.com/v1', model: 'm', models: [], acct: { uid: '9', localId: 's2.acct' } }], activeSiteId: 's1' };
    window.__presetAtelier.open('conn');
  });
  const bal = page.locator('.pa-live .pa-bal');
  await bal.waitFor();
  const S = () => page.evaluate(() => window.SillyTavern.getContext().extensionSettings.presetAtelier);
  const vault = () => page.evaluate(async () => (await import('/test/site/scripts/secrets.js')).secret_state.api_key_custom.map((x) => ({ ...x })));
  await page.waitForFunction(() => !!window.SillyTavern.getContext().extensionSettings.presetAtelier.sites[1].acct.secretId);
  const s2 = (await S()).sites[1];
  assert.deepEqual([s2.acct.uid, s2.acct.localId], ['9', undefined]);
  assert.equal(await page.evaluate(() => localStorage.getItem('presetAtelier:key:default-user:s2.acct')), null);
  assert.ok((await vault()).some((x) => x.id === s2.acct.secretId && /梧桐·系统访问令牌/.test(x.label)));
  ok('以前只存在本浏览器的令牌：打开连接页后存进酒馆密钥库，别的设备也能用');
  await bal.locator('[data-a=balq]').click();
  await page.waitForFunction(() => /不限额度/.test(document.querySelector('.pa-live .pa-bal')?.textContent || ''));
  assert.match(await bal.innerText(), /账户设置/);
  ok('不限额度的密钥：「自动」一行有「账户设置」');

  await bal.locator('[data-a=balacct]').click();
  await page.locator('.pa-sheet:has-text("查询账户余额") .pa-btn-primary').click();
  assert.equal(await page.locator('.pa-sheet [data-f=token]').count(), 1, '没填令牌不保存');
  await page.fill('.pa-sheet [data-f=uid]', '7');
  await page.fill('.pa-sheet [data-f=token]', 'Bearer tok-123');
  await page.locator('.pa-sheet:has-text("查询账户余额") .pa-btn-primary').click();
  await page.waitForFunction(() => /\$82\.38/.test(document.querySelector('.pa-live .pa-bal')?.textContent || ''));
  await page.evaluate(() => { window.firstFrame = document.querySelector('#pa-clean-fetch-frame'); });
  assert.equal(seen.at(-1).authorization, 'Bearer tok-123');
  assert.equal(seen.at(-1)['new-api-user'], '7');
  assert.match(await bal.innerText(), /账户/);
  assert.match(await page.locator('.pa-plan-sites .pa-site').first().innerText(), /余额 \$82\.38/);
  const st = (await S()).sites[0];
  assert.equal(st.acct.uid, '7');
  assert.ok(!JSON.stringify(st).includes('tok-123'), '令牌不写进酒馆设置文件');
  const v1 = await vault();
  assert.ok(v1.some((x) => x.id === st.acct.secretId && /月栖·系统访问令牌/.test(x.label)), '令牌存进酒馆密钥库');
  assert.equal(v1.find((x) => x.active)?.id, 'k1', '当前连接用的密钥不变');
  ok('填用户 ID 和系统访问令牌后查到账户余额 $82.38（与站点钱包页一致），令牌存进酒馆密钥库');

  // 用了 $0.50 之后再查：上一轮用量按账户已用额度算
  self = { quota: 40940000, used_quota: 11395000 };
  await bal.locator('[data-a=balq]').click();
  await page.waitForFunction(() => /\$81\.88/.test(document.querySelector('.pa-live .pa-bal')?.textContent || ''));
  assert.match(await bal.innerText(), /\$0\.50/);
  ok('再次查询：余额更新，按账户已用额度算出这一段用量 $0.50');

  // 站点不允许跨域：经酒馆后台转发，令牌由酒馆按编号从密钥库取出
  blockDirect = true;
  self = { quota: 40000000, used_quota: 12335000 };
  await bal.locator('[data-a=balq]').click();
  await page.waitForFunction(() => /\$80\.00/.test(document.querySelector('.pa-live .pa-bal')?.textContent || ''));
  const v = via.find((b) => b.custom_url === 'https://example.com/api/user/self#');
  assert.equal(v.secret_id, st.acct.secretId);
  assert.match(v.custom_include_headers, /New-Api-User: "7"/);
  assert.doesNotMatch(v.custom_include_headers, /tok-123/);
  ok('站点不允许跨域时经酒馆后台转发：令牌按编号由酒馆取出，只附加用户 ID');

  // 换了设备：本浏览器没有令牌留底、酒馆也不让读回，仍经酒馆后台查到
  blockDirect = false; exposure = false; via.length = 0;
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('presetAtelier:keycopy:')) localStorage.removeItem(k); });
  self = { quota: 39500000, used_quota: 12835000 };
  await bal.locator('[data-a=balq]').click();
  await page.waitForFunction(() => /\$79\.00/.test(document.querySelector('.pa-live .pa-bal')?.textContent || ''));
  assert.equal(via.find((b) => b.custom_url === 'https://example.com/api/user/self#')?.secret_id, st.acct.secretId);
  exposure = true;
  ok('换设备后不用重填：令牌在酒馆密钥库里，经酒馆后台查询');

  // 令牌不对：显示站点给的原因
  blockDirect = false; reject = true;
  await bal.locator('[data-a=balq]').click();
  await page.waitForFunction(() => /access token 无效/.test(document.querySelector('.pa-live .pa-bal')?.textContent || ''));
  ok('令牌不对时显示站点返回的原因');

  // 停用：回到按密钥查询
  reject = false;
  await bal.locator('[data-a=balacct]').click();
  await page.locator('.pa-sheet:has-text("查询账户余额") .pa-btn >> text=停用').click();
  await page.waitForFunction(() => /不限额度/.test(document.querySelector('.pa-live .pa-bal')?.textContent || ''));
  assert.equal((await S()).sites[0].acct, undefined);
  assert.ok(!(await vault()).some((x) => x.id === st.acct.secretId), '停用后从密钥库删除');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some((k) => localStorage.getItem(k) === 'tok-123')), false, '本浏览器的留底也删除');
  ok('停用后删除令牌，回到按密钥查询');
  const frame = page.locator('#pa-clean-fetch-frame');
  assert.equal(await frame.count(), 1);
  assert.ok(await page.evaluate(() => window.firstFrame === document.querySelector('#pa-clean-fetch-frame') && !window.intercepted));
  await frame.evaluate((f) => f.remove());

  const hostKey = 'api_key_host_example.com';
  const deletes = [];
  await page.route('**/api/secrets/delete', async (r) => {
    const body = r.request().postDataJSON();
    deletes.push(body);
    await page.evaluate(async ({ key, id }) => {
      const { secret_state } = await import('/test/site/scripts/secrets.js');
      secret_state[key] = secret_state[key].filter((x) => x.id !== id);
    }, body);
    await r.fulfill({ json: {} });
  });
  await page.evaluate(async () => {
    window.state = (await import('/test/site/scripts/secrets.js')).secret_state;
    window.changes = 0;
    if (!document.querySelector('#main_api')) document.body.insertAdjacentHTML('beforeend', '<select id="main_api" hidden></select>');
    window.jQuery('#main_api').on('change', () => window.changes++);
    window.sent = [];
    window.SillyTavern.getContext().providerRequests = {
      async send({ url, method, headers, signal }) {
        window.sent.push({ url, method, headers, cancellable: signal instanceof AbortSignal });
        if (window.mode === 401) return Response.json({ message: '认证失败' }, { status: 401 });
        if (window.mode === 403) return new Response('<html>拒绝访问</html>', { status: 403 });
        if (window.mode === 'redirect') throw new Error("redirect: 'error'");
        return Response.json({ data: url.endsWith('/self') ? { quota: 42000000 } : { quota_per_unit: 500000 } });
      }
    };
  });
  const saveToken = async (value) => {
    await page.locator('.pa-sheet').waitFor({ state: 'detached' });
    await bal.locator('[data-a=balacct]').click();
    await page.fill('.pa-sheet [data-f=uid]', '7');
    await page.fill('.pa-sheet [data-f=token]', value);
    await page.locator('.pa-sheet:has-text("查询账户余额") .pa-btn-primary').click();
  };
  const waitBalance = (msg) => page.waitForFunction((text) => document.querySelector('.pa-live .pa-bal')?.textContent.includes(text)
    && !document.querySelector('[data-a=balq]').disabled, msg);
  const query = async (mode, msg) => {
    await page.evaluate((m) => { window.mode = m; }, mode);
    await bal.locator('[data-a=balq]').click();
    await waitBalance(msg);
  };
  via.length = seen.length = 0;
  await saveToken('tok-provider');
  await waitBalance('$84.00');
  const acct = (await S()).sites[0].acct;
  assert.equal(acct.hostKey, hostKey);
  assert.ok(acct.hostSecretId && acct.secretId);
  assert.equal(await page.evaluate((k) => window.state[k].find((x) => x.active)?.id, hostKey), acct.hostSecretId);
  assert.deepEqual(await page.evaluate(() => window.sent), [
    { url: 'https://example.com/api/user/self', method: 'GET', headers: { Accept: 'application/json', 'New-Api-User': '7' }, cancellable: true },
    { url: 'https://example.com/api/status', method: 'GET', headers: { Accept: 'application/json' }, cancellable: true }
  ]);
  assert.equal(via.length + seen.length, 0);
  assert.equal(await frame.count(), 1);
  ok('官方转发只附加用户编号，不传认证头，不走直连和旧转发');

  await query(401, '认证失败');
  assert.match(await bal.innerText(), /401/);
  await query(403, '拒绝访问');
  assert.match(await bal.innerText(), /403/);
  assert.equal(via.length + seen.length, 0);
  ok('官方转发返回 JSON 401 和 HTML 403 时保留站点错误，不再降级');

  blockDirect = true;
  self = { quota: 42500000 };
  await query('redirect', '$85.00');
  assert.equal(via.at(-1).secret_id, acct.secretId);
  await page.route('**/proxy/**', (r) => r.fulfill({ status: 404 }));
  await page.route('**/api/backends/chat-completions/status', (r) => r.fulfill({ status: 502, body: '上游不可用' }), { times: 1 });
  await query('redirect', '上游不可用');
  assert.match(await bal.innerText(), /502/);
  await page.route('**/api/backends/chat-completions/status', () => {}, { times: 1 });
  await query('redirect', '超时');
  ok('官方转发未到达站点时降级，旧转发的 502 和超时可见');

  await bal.locator('[data-a=balacct]').click();
  await page.locator('.pa-sheet:has-text("查询账户余额") .pa-btn >> text=停用').click();
  await waitBalance('不限额度');
  assert.deepEqual(deletes, [{ key: hostKey, id: acct.hostSecretId }, { key: 'api_key_custom', id: acct.secretId }]);
  assert.equal(await page.evaluate(() => window.changes), 0);
  ok('停用时静默删除两个槽位，不触发主连接切换');

  blockDirect = false;
  const foreign = { id: 'foreign', label: '用户自存', active: true };
  await page.evaluate(({ hostKey, foreign }) => { window.state[hostKey] = [foreign]; window.sent = []; }, { hostKey, foreign });
  self = { quota: 43000000 };
  await saveToken('tok-direct');
  await waitBalance('$86.00');
  assert.deepEqual(await page.evaluate((k) => window.state[k], hostKey), [foreign]);
  assert.equal((await S()).sites[0].acct.hostSecretId, undefined);
  assert.equal(await page.evaluate(() => window.sent.length), 0);
  assert.equal(seen.at(-1).authorization, 'Bearer tok-direct');
  ok('用户已有活跃密钥时不覆盖、不借用，改用账户令牌直连');

  await page.evaluate((k) => { window.state[k] = []; }, hostKey);
  await query('success', '$84.00');
  assert.equal((await S()).sites[0].acct.hostKey, hostKey);
  assert.equal(await page.evaluate(() => window.sent.length), 2);
  ok('主机槽位空闲后，已有账户令牌自动镜像并走官方转发');

  assert.equal(await page.evaluate(() => window.intercepted), 0);
  await page.evaluate(() => window.__presetAtelier.destroy());
  assert.equal(await frame.count(), 0);
  ok('包装 fetch 后多次请求复用 iframe，移除后重建，销毁后清理');
  assert.deepEqual(errors, []);
  console.log('账户余额检查通过');
} finally {
  await browser.close();
}
