// 批量采集 → 筛选 → 选岗：一条命令跑完步骤 2-4
// 用法: node scripts/crawlrun.js [--data data] [--queries "关键词1,关键词2"] [--pages 3] [--from 1]
//                               [--city 100010000] [--limit 150] [--keep]
//
// 说明：
//   - 不传 --queries 时，优先用 data/profile.json 的 queries 数组；没有则取 classify 的关键词（去重、最多 16 个）
//   - 每个关键词单独调用 crawl.js（单次页面加载最多 5 页，默认 3 页）
//   - 默认先清掉 data/ 下旧的 q*.json，避免和上一轮采集混在一起；加 --keep 保留
//   - 关键词之间间隔 700ms，不并发
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i === -1 ? d : argv[i + 1]; };
const has = k => argv.includes('--' + k);

const DATA = path.resolve(ROOT, arg('data', 'data'));
const FROM = Number(arg('from', 1));
const PAGES = Math.min(5, Math.max(1, Number(arg('pages', 3))));
const CITY = String(arg('city', '100010000'));
const LIMIT = Number(arg('limit', 150));
const KEEP = has('keep');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

function loadQueries() {
  const q = arg('queries', '');
  if (q) return q.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
  const p = path.join(DATA, 'profile.json');
  if (!fs.existsSync(p)) {
    console.error('未传 --queries，且缺少 ' + p + '；请传 --queries 或先执行 profile.js');
    process.exit(2);
  }
  let P;
  try { P = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { console.error('profile.json 解析失败: ' + e.message); process.exit(2); }
  // 优先用 profile.queries（agent 写好的「方向+阶段」组合词），没有再退回 classify 关键词
  if (Array.isArray(P.queries) && P.queries.length) {
    return P.queries.map(s => String(s || '').trim()).filter(Boolean).slice(0, 24);
  }
  const out = [];
  for (const [dir, kws] of Object.entries(P.classify || {})) {
    if (dir === '_note' || !Array.isArray(kws)) continue;
    for (const k of kws) { const t = String(k || '').trim(); if (t && !out.includes(t)) out.push(t); }
  }
  return out.slice(0, 16);
}

(async () => {
  if (!fs.existsSync(DATA)) { console.error('数据目录不存在: ' + DATA); process.exit(2); }
  const QUERIES = loadQueries();
  if (!QUERIES.length) { console.error('没有可用的关键词：请在 --queries 指定，或在 profile.json 的 classify 里补关键词'); process.exit(2); }

  if (!KEEP) {
    for (const f of fs.readdirSync(DATA)) if (/^q.*\.json$/i.test(f)) fs.unlinkSync(path.join(DATA, f));
  }

  console.log(`[${now()}] 开始批量采集：${QUERIES.length} 个关键词 × 第 ${FROM}-${FROM + PAGES - 1} 页 → ${path.relative(ROOT, DATA) || '.'}/`);
  let bad = 0, okFiles = 0;
  for (let i = 0; i < QUERIES.length; i++) {
    const Q = QUERIES[i];
    const out = path.join(DATA, `q${i}.json`);
    const r = spawnSync(process.execPath, [
      path.join(__dirname, 'crawl.js'),
      '--query', Q, '--from', String(FROM), '--to', String(FROM + PAGES - 1),
      '--city', CITY, '--out', out,
    ], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
    const line = String(r.stdout || '').trim().split('\n')[0] || String(r.stderr || '').trim() || ('exit ' + r.status);
    if (r.status !== 0 || !fs.existsSync(out)) {
      bad++;
      console.log(`[${now()}] (${i + 1}/${QUERIES.length}) ${Q}: ✗ ${line}`);
      try { if (fs.existsSync(out)) fs.unlinkSync(out); } catch {}
    } else {
      okFiles++;
      console.log(`[${now()}] (${i + 1}/${QUERIES.length}) ${Q}: ${line}`);
    }
    await sleep(700);
  }
  console.log(`\n[${now()}] 采集结束：成功 ${okFiles}/${QUERIES.length} 个关键词${bad ? '，失败 ' + bad + ' 个（多为限流 code=37 或未登录）' : ''}`);
  if (!okFiles) { console.error('没有采集到任何数据，终止。先检查登录态/限流，再重跑。'); process.exit(4); }

  console.log('\n===== filter.js =====');
  const f = spawnSync(process.execPath, [path.join(__dirname, 'filter.js'), '--data', DATA], { cwd: ROOT, encoding: 'utf8' });
  process.stdout.write(String(f.stdout || ''));
  if (f.status !== 0) { console.error(String(f.stderr || '').trim() || ('filter.js exit ' + f.status)); process.exit(f.status || 1); }

  console.log('\n===== select.js =====');
  const s = spawnSync(process.execPath, [path.join(__dirname, 'select.js'), '--data', DATA, '--limit', String(LIMIT)], { cwd: ROOT, encoding: 'utf8' });
  process.stdout.write(String(s.stdout || ''));
  if (s.status !== 0) { console.error(String(s.stderr || '').trim() || ('select.js exit ' + s.status)); process.exit(s.status || 1); }

  let n = 0;
  try { n = JSON.parse(fs.readFileSync(path.join(DATA, 'shortlist.json'), 'utf8')).length; } catch {}
  console.log(`\n[${now()}] 短名单 ${n} 条 → ${path.join(path.relative(ROOT, DATA) || '.', 'shortlist.json')}`);
  if (n < LIMIT) console.log(`⚠ 只选出 ${n} 个，少于目标 ${LIMIT} 个：可增加关键词/页数，或放宽 profile 里的排除条件后重跑`);
  if (n > 0) console.log(`下一步: node scripts/fav.js --limit ${n} --interval 60` + (path.relative(ROOT, DATA) && path.relative(ROOT, DATA) !== 'data' ? ` --data ${path.relative(ROOT, DATA)}` : ''));
})().catch(e => { console.error('FATAL ' + (e && e.message)); process.exitCode = 1; });
