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
    const lb = card && card.querySelector('a.btn-like');
    if (!lb || !/取消感兴趣/.test(lb.innerText || '')) continue; // 只认已收藏卡片，避免误取推荐流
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

// 点击后轮询确认：连续 3 次状态不变判失败并原地重点一次（最多 2 次点击），
// 不再干等 25 秒，也不用等下一轮（60 秒间隔 + 重新导航）
async function applyWithRetry(C) {
  let last = null;
  for (let tryN = 1; tryN <= 2; tryN++) {
    const c = await C.evalJSON(CLICK_START);
    if (!c || !c.ok) return { ok: false, detail: last };
    if (tryN > 1) await sleep(800);
    let unchanged = 0, prevSig = '';
    for (let w = 0; w < 25; w++) {
      await sleep(1000);
      // 今日已达沟通上限（硬限制）：立即停止本轮，不要把岗位误记成失败
      const lim = await C.evalJSON(LIMIT_CHECK);
      if (lim && lim.hit) return { ok: false, limit: true, detail: last };
      // 弹窗：出现就确认
      const dlg = await C.evalJSON(CONFIRM);
      if (dlg && dlg.clicked) { await sleep(1200); unchanged = 0; prevSig = ''; continue; }
      const d = await C.evalJSON(DETAIL);
      if (!d) continue;
      last = d;
      if (d.closed) return { ok: false, closed: true, detail: d };
      if (d.started) return { ok: true, detail: d };
      const sig = (d.text || '') + '|' + (d.noBtn ? 'x' : 'b');
      if (sig === prevSig) unchanged++; else { unchanged = 0; prevSig = sig; }
      if (unchanged >= 3) break;
    }
  }
  return { ok: false, detail: last };
}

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

// 硬上限：BOSS 提示「您已达到沟通上限 您今天已与150位BOSS沟通，休息一下，明天再来」
const LIMIT_CHECK = `(() => {
  const t = document.body ? document.body.innerText : '';
  return JSON.stringify({ hit: /已达到沟通上限|今天已与\\d+位BOSS沟通，休息一下|次数已达上限/.test(t) });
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

      // 点击立即沟通；连续 3 次状态不变判失败并原地重试一次（最多 2 次点击）
      const res = await applyWithRetry(C);
      const v = res.detail || null;
      const q = await C.evalJSON(QUOTA);

      if (res.ok) {
        await C.evalx(UNFAV);
        ok++;
        state.done.push(first.id);
        delete state.failed[first.id];
        save();
        log({ t: new Date().toISOString(), id: first.id, txt: first.txt, applied: true, unfaved: true });
        console.log(`[${now()}] ✓ #${state.done.length} ${d.name}${q && q.left !== null ? ' | 今日还剩 ' + q.left + ' 次' : ''}`);
      } else if (res.closed) {
        console.log(`[${now()}] ⊘ 职位已关闭 ${d.name || first.txt.slice(0, 30)}`);
        state.closed.push(first.id);
        save();
        await C.evalx(UNFAV);
        skipped++;
        continue;
      } else if (res.limit || (q && q.left === 0)) {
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

  // 导出未投递清单：失败且不在 done 里的岗位，方便人工决定继续还是放弃
  try {
    const doneSet = new Set(state.done || []);
    const failedIds = Object.keys(state.failed || {}).filter(id => !doneSet.has(id));
    if (failedIds.length) {
      const txtById = {};
      try {
        for (const line of fs.readFileSync(SKIP_PATH, 'utf8').split('\n')) {
          if (!line) continue;
          let r; try { r = JSON.parse(line); } catch { continue; }
          if (r.id && r.txt) txtById[r.id] = r.txt;
        }
      } catch {}
      const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const rows = ['岗位ID,岗位信息,失败原因,尝试次数,链接'];
      for (const id of failedIds) {
        rows.push([id, txtById[id] || '', state.failed[id] || '', state.failed[id] || 0,
          'https://www.zhipin.com/job_detail/' + id + '.html'].map(esc).join(','));
      }
      const outCsv = path.join(DATA, '未投递清单.csv');
      fs.writeFileSync(outCsv, '\ufeff' + rows.join('\n'), 'utf8');
      console.log(`未投递清单已导出：${outCsv}（${failedIds.length} 个）`);
    }
  } catch {}
})().catch(e => { console.error('FATAL ' + (e && e.message)); process.exitCode = 1; });
