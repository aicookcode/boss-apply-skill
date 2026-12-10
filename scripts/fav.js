// 批量收藏：按 shortlist.json 顺序打开详情页点「感兴趣」
// 用法: node fav.js [--data data] [--limit 150] [--interval 60]
//
// 关键约束：
//   - 复用已有标签页，不新建（Electron 不支持 Target.createTarget）
//   - 每个岗位间隔 interval 秒，不要压缩
//   - 已收藏过的会自动跳过，不计数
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

let state = { done: [], failed: {} };
if (fs.existsSync(STATE_PATH)) {
  try { state = Object.assign(state, JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))); } catch {}
}
state.done = state.done || [];
state.failed = state.failed || {};
const skip = new Set(state.done);
const save = () => fs.writeFileSync(STATE_PATH, JSON.stringify(state), 'utf8');
const log = o => fs.appendFileSync(LOG_PATH, JSON.stringify(o) + '\n', 'utf8');
const now = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

// 页面探针：等按钮渲染出来，并判断当前收藏状态
const PROBE = `(() => {
  const btns = [...document.querySelectorAll('a.btn-interest')];
  const b = btns.find(x => x.offsetParent !== null) || btns[0];
  if (!b) {
    const t = document.body ? document.body.innerText : '';
    if (/职位已关闭|该职位已下线/.test(t)) return JSON.stringify({ closed: true });
    return JSON.stringify({ ready: false });
  }
  const txt = (b.innerText || '').trim();
  const name = (document.querySelector('h1') || {}).innerText || document.title;
  return JSON.stringify({
    ready: true,
    faved: /已感兴趣|取消/.test(txt),
    name: name.trim().slice(0, 60)
  });
})()`;

const CLICK = `(() => {
  const btns = [...document.querySelectorAll('a.btn-interest')];
  const b = btns.find(x => x.offsetParent !== null) || btns[0];
  if (!b) return JSON.stringify({ ok: false, why: 'no-button' });
  b.scrollIntoView({ block: 'center' });
  b.click();
  return JSON.stringify({ ok: true });
})()`;

(async () => {
  const todo = list.filter(j => !skip.has(j.id));
  console.log(`[${now()}] 待收藏 ${Math.min(todo.length, LIMIT)} 个，间隔 ${INTERVAL}s，已完成 ${state.done.length}/${list.length}`);

  let ok = 0, already = 0, closed = 0, fail = 0, processed = 0;

  while (ok < LIMIT && processed < LIMIT * 3) {
    const job = list.find(j => !skip.has(j.id));
    if (!job) { console.log('清单已全部处理完'); break; }
    processed++;

    let C = null;
    try {
      C = await connect('zhipin.com');
      await C.nav('https://www.zhipin.com/job_detail/' + job.id + '.html', 2000);

      let d = null;
      for (let i = 0; i < 12; i++) {
        await sleep(1000);
        d = await C.evalJSON(PROBE);
        if (d && (d.ready || d.closed)) break;
      }
      C.close();
      C = null;

      if (!d) throw new Error('PAGE_TIMEOUT');

      if (d.closed) {
        console.log(`[${now()}] ⊘ 职位已关闭 ${job.name.slice(0, 26)}`);
        closed++; skip.add(job.id); save();
        continue;
      }
      if (d.faved) {
        console.log(`[${now()}] ✓ 已收藏过 ${job.name.slice(0, 26)}`);
        already++; skip.add(job.id); state.done.push(job.id); save();
        continue;
      }

      C = await connect('zhipin.com');
      const r = await C.evalJSON(CLICK);
      await sleep(2500);
      const v = await C.evalJSON(PROBE);
      C.close();
      C = null;

      if (r && r.ok && v && v.faved) {
        console.log(`[${now()}] ✓ ${ok + 1}/${LIMIT} ${job.name.slice(0, 30)} | ${job.salary} | ${job.city}`);
        ok++; skip.add(job.id); state.done.push(job.id);
        delete state.failed[job.id];
        save();
        log({ t: new Date().toISOString(), id: job.id, name: job.name, brand: job.brand, salary: job.salary, city: job.city });
      } else {
        throw new Error('NOT_CONFIRMED');
      }
    } catch (e) {
      if (C) { try { C.close(); } catch {} }
      const n = (state.failed[job.id] || 0) + 1;
      state.failed[job.id] = n;
      save();
      console.log(`[${now()}] ✗ 未确认 ${job.name.slice(0, 26)}（第 ${n} 次）${e.message}`);
      if (n >= 3) { skip.add(job.id); console.log('  ⚠ 已失败 3 次，跳过'); }
    }

    if (ok < LIMIT) await sleep(INTERVAL * 1000);
  }

  console.log(`\n[${now()}] 结束：新收藏 ${ok}、已收藏过 ${already}、已关闭 ${closed}、累计 ${state.done.length}`);
})().catch(e => { console.error('FATAL ' + (e && e.message)); process.exitCode = 1; });
