// 打分 + 配额：读 candidates.json 与 profile.json，产出 shortlist.json
// 用法: node select.js [--data data] [--profile profile.json] [--limit 150]
const fs = require('fs');
const path = require('path');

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
const LIMIT = Number(arg('limit', 150));

const cand = JSON.parse(fs.readFileSync(path.join(DATA, 'candidates.json'), 'utf8'));

// 已处理过的岗位不再入选（收藏过或投递过）
const done = new Set();
['done.json', 'applied.json'].forEach(f => {
  const p = path.join(DATA, f);
  if (!fs.existsSync(p)) return;
  try { (JSON.parse(fs.readFileSync(p, 'utf8')) || []).forEach(id => done.add(id)); } catch {}
});
let pool = cand.filter(j => !done.has(j.id));

// 同一公司同一岗位去重：同一岗位可能以不同岗位ID重复出现，按「公司+标题」判定
const normKey = s => String(s || '').replace(/\s+/g, '').replace(/[（）()【】\[\]·、\/|｜\-—_·]/g, '').toLowerCase();
const readJSONL = f => {
  const p = path.join(DATA, f);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
};
const appliedTxts = readJSONL('apply_log.jsonl').map(r => normKey(r.txt)).filter(Boolean);
const favKeys = new Set();
for (const r of readJSONL('fav_log.jsonl')) {
  const b = normKey(r.brand || ''), n = normKey(r.name || r.title || '');
  if (b && n) favKeys.add(b + '|' + n);
}
const beforeSame = pool.length;
pool = pool.filter(j => {
  const b = normKey(j.brand), t = normKey(j.name);
  if (!b || !t) return true;
  if (favKeys.has(b + '|' + t)) return false;
  if (appliedTxts.some(txt => txt.includes(b) && txt.includes(t))) return false;
  return true;
});
const sameRemoved = beforeSame - pool.length;

// 归类：按 profile.classify 的规则顺序匹配，先命中先归类
// classify 为空时不分类，全部归入「全部」，不做方向配额
const rules = Object.entries(P.classify || {}).filter(([k]) => k !== '_note');
const hasClassify = rules.length > 0;
function classify(name) {
  for (const [dir, kws] of rules) {
    if ((kws || []).some(k => name.includes(k))) return dir;
  }
  return hasClassify ? null : '全部';
}
pool = pool.filter(j => { j.dir = classify(j.name || ''); return j.dir; });

// 打分
const W = P.weights || {};
const smin = Number.isFinite(P.salary && P.salary.min) ? P.salary.min : null;
const smax = Number.isFinite(P.salary && P.salary.max) ? P.salary.max : null;
const mid = smin !== null && smax !== null ? (smin + smax) / 2 : null;
function score(j) {
  let s = 0;
  s += W.directionMatch || 40;

  const m = (j.lo + j.hi) / 2;
  if (mid && m > 0 && j.monthly !== false) {
    const dist = Math.abs(m - mid) / mid;
    s += (W.salaryFit || 25) * Math.max(0, 1 - dist);
  } else {
    // 未设薪资区间或日薪/时薪岗位：不参与 K 区间拟合，给一半分
    s += (W.salaryFit || 25) * 0.5;
  }

  const scale = j.scale || '';
  if (/10000|1000-9999/.test(scale)) s += W.companyScale || 15;
  else if (/500-999/.test(scale)) s += (W.companyScale || 15) * 0.6;
  else s += (W.companyScale || 15) * 0.3;

  s += (W.freshness || 20) * 0.5;
  return Math.round(s * 10) / 10;
}
pool.forEach(j => {
  j.score = score(j);
  j.url = 'https://www.zhipin.com/job_detail/' + j.id + '.html';
});
pool.sort((a, b) => b.score - a.score);

// 池内同岗去重：同一公司同一标题只留分数最高的一个
const seenBT = new Set();
const beforeDup = pool.length;
pool = pool.filter(j => {
  const k = normKey(j.brand) + '|' + normKey(j.name);
  if (seenBT.has(k)) return false;
  seenBT.add(k);
  return true;
});
const dupRemoved = beforeDup - pool.length;

// 配额分配：先按 profile.directions 的比例切，供给不足时缺口让给其他方向
const quota = Object.entries(P.directions || {}).filter(([k]) => k !== '_note');
const totalQuota = quota.reduce((s, [, v]) => s + v, 0) || LIMIT;
const perCompany = (P.quota && P.quota.perCompany) || 2;

const cap = {};
if (!quota.length) {
  // 未配置方向配额时不做方向限制，只按单公司上限和分数取
  cap.__all = Infinity;
}
quota.forEach(([d, v]) => {
  // 至少给 1 个名额，避免总量小时小方向被四舍五入成 0
  cap[d] = Math.max(1, Math.round(v / totalQuota * LIMIT));
});

const picked = [];
const coCount = {};
const dirCount = {};
for (const j of pool) {
  if (picked.length >= LIMIT) break;
  const c = coCount[j.brand] || 0;
  if (c >= perCompany) continue;
  const dc = dirCount[j.dir] || 0;
  const limitForDir = cap.__all !== undefined ? cap.__all : (cap[j.dir] || 0);
  if (dc >= limitForDir) continue;
  picked.push(j);
  coCount[j.brand] = c + 1;
  dirCount[j.dir] = dc + 1;
}
// 配额没用满时，放宽方向限制补齐
if (picked.length < LIMIT) {
  for (const j of pool) {
    if (picked.length >= LIMIT) break;
    if (picked.some(x => x.id === j.id)) continue;
    const c = coCount[j.brand] || 0;
    if (c >= perCompany) continue;
    picked.push(j);
    coCount[j.brand] = c + 1;
  }
}

fs.writeFileSync(path.join(DATA, 'shortlist.json'), JSON.stringify(picked), 'utf8');

console.log('候选池：' + pool.length + '（历史同岗剔除 ' + sameRemoved + '，池内同岗去重 ' + dupRemoved + '） | 入选：' + picked.length);
console.log('方向分布：' + JSON.stringify(dirCount));
const cityCount = {};
picked.forEach(j => { cityCount[j.city] = (cityCount[j.city] || 0) + 1; });
console.log('城市分布：' + Object.entries(cityCount).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, n]) => c + ':' + n).join(' '));
console.log('分数区间：' + (picked.length ? picked[picked.length - 1].score + ' ~ ' + picked[0].score : '-'));
console.log('已写入 ' + path.join(DATA, 'shortlist.json'));
