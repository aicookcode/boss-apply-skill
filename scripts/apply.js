// 批量投递：按收藏夹顺序「立即沟通」→ 取消收藏 → 下一个
// 用法: node apply.js [--data data] [--limit 150] [--interval 60]
//
// 流程要点：
//   1. 打开收藏页，取第一个仍被收藏的岗位（收藏夹按时间倒序，最新的在前）
//   2. 进详情页，点可见的「立即沟通」
//   3. 处理两个弹窗：「工作经历不匹配」与「温馨提示：今日沟通次数」
//   4. 确认状态变成「继续沟通」后，取消收藏
//   5. 间隔 interval 秒处理下一个
const fs = require('fs');
const path = require('path');
const { connect, sleep } = require('./cdp');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i === -1 ? d : argv[i + 1]; };

const DATA = path.resolve(ROOT, arg('data', 'data'));
const PROFILE_PATH = path.resolve(ROOT, arg('profile', path.join(DATA, 'profile.json')));
if (!fs.existsSync(PROFILE_PATH)) {
  console.error('缺少 ' + PROFILE_PATH + '。先执行 node scripts/profile.js --infer，或由 agent 依据用户描述写入。');
  process.exit(2);
}
const P = JSON.parse(fs.readFileSync(PROFILE_PATH, 'utf8'));
const LIMIT = Number(arg('limit', (P.quota && P.quota.daily) || 150));
const INTERVAL = Number(arg('interval', (P.quota && P.quota.intervalSec) || 60));
const BLACK = (P.blacklist && P.blacklist.companies) || [];

const STATE_PATH = path.join(DATA, 'apply_state.json');
const LOG_PATH = path.join(DATA, 'apply_log.jsonl');
const SKIP_PATH = path.join(DATA, 'skipped.jsonl');

let state = { done: [], closed: [], failed: {} };
if (fs.existsSync(STATE_PATH)) {
  try { state = Object.assign(state, JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))); } catch {}
}
const save = () => fs.writeFileSync(STATE_PATH, JSON.stringify(state), 'utf8');
const now = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

// 收藏页：取第一个仍被收藏的岗位
const FIRST_FAV = `(() => {
  const as = [...document.querySelectorAll('a[href*="job_detail"]')];
  for (const a of as) {
    const m = a.href.match(/job_detail\\/([A-Za-z0-9_-]+)\\.html/);
    if (!m) continue;
    const card = a.closest('li') || a.parentElement;
    const txt = (card ? card.innerText : '').replace(/\\n/g, '|').slice(0, 300);
    return JSON.stringify({ id: m[1], txt, url: 'https://www.zhipin.com/job_detail/' + m[1] + '.html' });
  }
  return JSON.stringify(null);
})()`;

// 详情页：找可见的沟通按钮，同时读出职位信息
const DETAIL = `(() => {
  const all = [...document.querySelectorAll('a.btn-startchat')];
  const b = all.find(x => x.offsetParent !== null);
  const t = document.body ? document.body.innerText : '';
  const name = (document.querySelector('h1') || {}).innerText || '';
  const closed = /职位已关闭|该职位已下线|停止招聘/.test(t);
  if (!b) return JSON.stringify({ closed, noBtn: true, name: name.trim().slice(0, 60) });
  return JSON.stringify({
    closed,
    text: (b.innerText || '').trim(),
    started: /继续沟通/.test(b.innerText || ''),
    name: name.trim().slice(0, 60)
  });
})()`;

const CLICK_START = `(() => {
  const all = [...document.querySelectorAll('a.btn-startchat')];
  const b = all.find(x => x.offsetParent !== null);
  if (!b) return JSON.stringify({ ok: false });
  b.scrollIntoView({ block: 'center' });
  b.click();
  return JSON.stringify({ ok: true });
})()`;

// 弹窗：两个已知弹窗都用 span.btn.btn-sure 确认
const CONFIRM = `(() => {
  const sels = ['.dialog-container span.btn.btn-sure', '.boss-dialog span.btn.btn-sure', 'span.btn.btn-sure'];
  for (const s of sels) {
    const el = document.querySelector(s);
    if (el && el.offsetParent !== null) {
      el.click();
      return JSON.stringify({ clicked: true, sel: s });
    }
  }
  const ok = [...document.querySelectorAll('a,button,span')].find(x =>
    /^好$|^我知道了$|^确定$/.test((x.innerText || '').trim()) && x.offsetParent !== null);
  if (ok) { ok.click(); return JSON.stringify({ clicked: true, text: '好' }); }
  return JSON.stringify({ clicked: false });
})()`;

const QUOTA = `(() => {
  const t = document.body ? document.body.innerText : '';
  const m = t.match(/还剩\\s*(\\d+)\\s*次/);
  return JSON.stringify({ left: m ? Number(m[1]) : null });
})()`;

const UNFAV = `(() => {
  const btns = [...document.querySelectorAll('a.btn-interest')];
  const b = btns.find(x => /取消|已感兴趣/.test(x.innerText || '')) || btns[0];
  if (!b) return JSON.stringify({ ok: false });
  b.click();
  return JSON.stringify({ ok: true });
})()`;

const log = o => fs.appendFileSync(LOG_PATH, JSON.stringify(o) + '\n', 'utf8');
const skipLog = o => fs.appendFileSync(SKIP_PATH, JSON.stringify(o) + '\n', 'utf8');

(async () => {
  console.log(`[${now()}] 开始：目标 ${LIMIT} 个，间隔 ${INTERVAL}s，历史已完成 ${state.done.length}`);

  let ok = 0, skipped = 0, processed = 0;
  let stopReason = null;
  let exhausted = false;

  while (ok < LIMIT && processed < LIMIT * 2 + 20) {
    processed++;
    let C = null;
    let job = null;

    try {
      C = await connect('zhipin.com');
      await C.nav('https://www.zhipin.com/web/geek/recommend?tab=4&sub=1&page=1&tag=4', 3500);

      let first = null;
      for (let i = 0; i < 8; i++) {
        first = await C.evalJSON(FIRST_FAV);
        if (first) break;
        await sleep(1000);
      }
      if (!first) {
        exhausted = true;
        break;
      }
      job = first;

      // 黑名单
      if (BLACK.some(k => first.txt.includes(k))) {
        console.log(`[${now()}] ⊘ 黑名单，跳过 ${first.txt.slice(0, 40)}`);
        skipLog({ t: new Date().toISOString(), id: first.id, why: 'blacklist', txt: first.txt });
        await C.nav('https://www.zhipin.com/job_detail/' + first.id + '.html', 1500);
        await C.evalx(UNFAV);
        skipped++;
        continue;
      }

      // 已处理过的不再重复投
      if (state.done.includes(first.id)) {
        await C.nav('https://www.zhipin.com/job_detail/' + first.id + '.html', 1500);
        await C.evalx(UNFAV);
        skipped++;
        continue;
      }

      await C.nav(first.url, 2500);
      let d = null;
      for (let i = 0; i < 12; i++) {
        d = await C.evalJSON(DETAIL);
        if (d && !d.noBtn) break;
        await sleep(1000);
      }
      if (!d) throw new Error('PAGE_TIMEOUT');

      if (d.closed) {
        console.log(`[${now()}] ⊘ 职位已关闭 ${d.name || first.txt.slice(0, 30)}`);
        state.closed.push(first.id);
        save();
        await C.evalx(UNFAV);
        skipped++;
        continue;
      }

      if (d.started) {
        console.log(`[${now()}] ⊘ 已沟通过，取消收藏 ${d.name}`);
        skipLog({ t: new Date().toISOString(), id: first.id, why: 'already', txt: first.txt });
        state.done.push(first.id);
        save();
        await C.evalx(UNFAV);
        skipped++;
        continue;
      }

      // 点击立即沟通
      await C.evalJSON(CLICK_START);
      await sleep(2000);

      // 处理弹窗，最多 3 次
      for (let i = 0; i < 3; i++) {
        const c = await C.evalJSON(CONFIRM);
        if (!c || !c.clicked) break;
        await sleep(1500);
      }

      const v = await C.evalJSON(DETAIL);
      const q = await C.evalJSON(QUOTA);

      if (v && v.started) {
        await C.evalx(UNFAV);
        ok++;
        state.done.push(first.id);
        delete state.failed[first.id];
        save();
        log({ t: new Date().toISOString(), id: first.id, txt: first.txt, applied: true, unfaved: true });
        console.log(`[${now()}] ✓ #${state.done.length} ${d.name}${q && q.left !== null ? ' | 今日还剩 ' + q.left + ' 次' : ''}`);
      } else if (q && q.left === 0) {
        console.log('今日沟通次数已用完，停止。');
        stopReason = 'QUOTA';
        break;
      } else {
        throw new Error('NOT_CONFIRMED');
      }
    } catch (e) {
      if (job) {
        const n = (state.failed[job.id] || 0) + 1;
        state.failed[job.id] = n;
        save();
        console.log(`[${now()}] ✗ 投递未确认（第 ${n} 次）${e.message}`);
        if (n >= 3) {
          console.log('  ⚠ 已失败 3 次，跳过');
          skipLog({ t: new Date().toISOString(), id: job.id, why: 'failed3', txt: job.txt });
        }
      } else {
        console.log(`[${now()}] ✗ ${e.message}`);
      }
    } finally {
      if (C) { try { C.close(); } catch {} }
    }

    if (ok < LIMIT) await sleep(INTERVAL * 1000);
  }

  console.log(`\n[${now()}] 结束${stopReason ? '（' + stopReason + '）' : ''}：本次成功 ${ok}、跳过 ${skipped}、累计 ${state.done.length}`);

  // 目标没达成时说明差在哪
  if (ok < LIMIT) {
    const gap = LIMIT - ok;
    if (stopReason === 'QUOTA') {
      console.log(`目标 ${LIMIT} 个，实际投递 ${ok} 个：今日沟通次数已用完，差 ${gap} 个。明天 0 点后再继续。`);
    } else if (exhausted) {
      if (ok === 0) {
        console.log('收藏夹里没有可投的岗位：可能为空，或剩下的都已沟通过/已关闭。');
      } else {
        console.log(`目标 ${LIMIT} 个，实际投递 ${ok} 个：收藏夹已没有可投的岗位，差 ${gap} 个。`);
      }
      console.log('需要先补收藏：node scripts/crawl.js → filter.js → select.js → fav.js，再重跑本命令。');
    } else {
      console.log(`目标 ${LIMIT} 个，实际投递 ${ok} 个：连续失败过多提前停止，差 ${gap} 个。检查登录态与页面是否可见。`);
    }
  }
})().catch(e => { console.error('FATAL ' + (e && e.message)); process.exitCode = 1; });
