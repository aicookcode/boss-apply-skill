// 批量收藏：按 shortlist.json 顺序打开详情页点「感兴趣」
// 用法: node fav.js [--data data] [--limit 150] [--interval 60]
//
// 关键约束：
//   - 复用已有标签页，不新建（Electron 不支持 Target.createTarget）
//   - 每个岗位间隔 interval 秒，不要压缩
//   - 已收藏过的会自动跳过，不计数
//   - 遇到登录失效 / 验证码页立即中止本轮（LOGIN / VERIFY），不把验证页当成「未确认」重试
const fs = require('fs');
const path = require('path');
const { connect, sleep } = require('./cdp');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i === -1 ? d : argv[i + 1]; };

const DATA = path.resolve(ROOT, arg('data', 'data'));
const LIMIT = Number(arg('limit', 150));
const INTERVAL = Number(arg('interval', 60));

const SHORT = path.join(DATA, 'shortlist.json');
const STATE_PATH = path.join(DATA, 'fav_state.json');
const LOG_PATH = path.join(DATA, 'fav_log.jsonl');

if (!fs.existsSync(SHORT)) {
  console.error('缺少 shortlist.json，先执行 select.js');
  process.exit(2);
}
const list = JSON.parse(fs.readFileSync(SHORT, 'utf8'));

let state = { done: [], closed: [], failed: {}, attempts: {} };
if (fs.existsSync(STATE_PATH)) {
  try { state = Object.assign(state, JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))); } catch {}
}
state.done = state.done || []; state.closed = state.closed || [];
state.failed = state.failed || {}; state.attempts = state.attempts || {};
const skip = new Set([...state.done, ...state.closed]);
const save = () => fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 1), 'utf8');
const log = o => fs.appendFileSync(LOG_PATH, JSON.stringify(o) + '\n', 'utf8');
const now = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

// 页面探针：等按钮渲染出来，判断收藏状态 / 关闭 / 登录 / 验证码
// 验证码判定必须同时看 DOM 元素和窄文案：职位描述里出现「安全验证平台」之类的词不能误判
const PROBE = `(() => {
  const txt = document.body.innerText;
  const pick = sel => [...document.querySelectorAll(sel)].find(e => e.offsetParent) || document.querySelector(sel);
  const int = pick('a.btn-interest');
  return JSON.stringify({
    u: location.href,
    ready: !!int,
    closed: /职位已关闭|该职位已下线|职位不存在/.test(txt),
    needLogin: /扫码登录|密码登录|登录\\/注册/.test(txt.slice(0, 600)),
    verify: !!([...document.querySelectorAll('.geetest_panel,.geetest_holder,#nc_1_wrapper,.nc-container,[class*=captcha],[class*=verify-wrap],[class*=verify-slider]')].find(e => e.offsetParent)) || /请完成安全验证|拖动滑块|滑动验证|请完成验证/.test(txt),
    intTxt: int ? int.innerText.trim() : '',
    title: document.title.slice(0, 30)
  });
})()`;

const CLICK_FAV = `(() => {
  const b = [...document.querySelectorAll('a.btn-interest')].find(e => e.offsetParent) || document.querySelector('a.btn-interest');
  if (!b) return JSON.stringify({ ok: false, why: 'no-btn' });
  const before = b.innerText.trim();
  if (before !== '感兴趣') return JSON.stringify({ ok: true, already: true, before });
  b.click();
  return JSON.stringify({ ok: true, clicked: true, before });
})()`;

async function waitDetail(C) {
  for (let w = 0; w < 30; w++) {
    await sleep(800);
    const d = await C.evalJSON(PROBE);
    if (d && (d.ready || d.closed)) return d;
  }
  return null;
}

(async () => {
  const todo = list.filter(j => !skip.has(j.id));
  console.log(`[${now()}] 待收藏 ${Math.min(todo.length, LIMIT)} 个，间隔 ${INTERVAL}s，已完成 ${state.done.length}/${list.length}`);

  let ok = 0, already = 0, closed = 0, fail = 0, aborted = null, processed = 0;

  while (ok < LIMIT && processed < LIMIT * 3) {
    const t0 = Date.now();
    const job = list.filter(j => !skip.has(j.id))[0];
    if (!job) { console.log(`[${now()}] 清单已全部处理完`); break; }
    let C = null;

    try {
      C = await connect('zhipin.com');
      await C.nav('https://www.zhipin.com/job_detail/' + job.id + '.html', 0);
      const d = await waitDetail(C);
      if (!d) throw new Error('PAGE_TIMEOUT');
      if (d.needLogin) { aborted = 'LOGIN'; break; }
      if (d.verify) { aborted = 'VERIFY'; break; }

      if (d.closed) {
        closed++; skip.add(job.id); state.closed.push(job.id);
        console.log(`[${now()}] ⊘ 职位已关闭 ${String(job.name || '').slice(0, 30)}`);
        save(); processed++; continue;
      }

      const r = await C.evalJSON(CLICK_FAV);
      if (r && r.already) {
        already++; skip.add(job.id); state.done.push(job.id);
        console.log(`[${now()}] ✓ 已收藏过 ${String(job.name || '').slice(0, 30)}`);
        save(); processed++; continue;
      }

      // 轮询确认按钮变成「取消感兴趣」
      let okFav = false;
      for (let w = 0; w < 20; w++) {
        await sleep(1000);
        const p = await C.evalJSON(PROBE);
        if (p && /取消感兴趣/.test(p.intTxt)) { okFav = true; break; }
      }

      if (okFav) {
        ok++; skip.add(job.id); state.done.push(job.id);
        delete state.failed[job.id];
        log({ t: new Date().toISOString(), id: job.id, name: job.name, brand: job.brand, salary: job.salary, city: job.city });
        console.log(`[${now()}] ✓ ${state.done.length}/${list.length} ${String(job.name || '').slice(0, 34)} | ${job.salary} | ${job.city}`);
      } else {
        fail++;
        state.attempts[job.id] = (state.attempts[job.id] || 0) + 1;
        state.failed[job.id] = 'not-confirmed';
        if (state.attempts[job.id] >= 3) skip.add(job.id);
        console.log(`[${now()}] ✗ 未确认 ${String(job.name || '').slice(0, 30)}（第 ${state.attempts[job.id]} 次）`);
      }
      save(); processed++;
    } catch (e) {
      fail++;
      const msg = e && e.message;
      if (/NO_TARGET/.test(msg || '')) { aborted = 'NO_TARGET'; break; }
      console.log(`[${now()}] ✗ 异常 ${msg} | ${String(job.name || '').slice(0, 26)}`);
      state.attempts[job.id] = (state.attempts[job.id] || 0) + 1;
      state.failed[job.id] = 'err:' + msg;
      if (state.attempts[job.id] >= 3) skip.add(job.id);
      save(); processed++;
    } finally { if (C) { try { C.close(); } catch {} } }

    if (aborted) break;
    const elapsed = Date.now() - t0;
    const wait = Math.max(3, INTERVAL - Math.round(elapsed / 1000));
    if (ok < LIMIT && processed < LIMIT * 3) await sleep(wait * 1000);
  }

  if (aborted === 'LOGIN') console.log(`[${now()}] ⚠ 登录已失效，已中止：请在浏览器里重新登录后重跑`);
  if (aborted === 'VERIFY') console.log(`[${now()}] ⚠ 页面出现验证码，已中止：请先在浏览器里手动完成验证后重跑`);
  if (aborted === 'NO_TARGET') console.log(`[${now()}] ⚠ 浏览器里找不到 BOSS 直聘标签页，请先在内置浏览器打开 zhipin.com 后重跑`);
  console.log(`\n[${now()}] 结束：新收藏 ${ok}、已收藏过 ${already}、已关闭 ${closed}、失败 ${fail}、累计 ${state.done.length}${aborted ? ' | 中止 ' + aborted : ''}`);
})().catch(e => { console.error('FATAL ' + (e && e.message)); process.exitCode = 1; });
