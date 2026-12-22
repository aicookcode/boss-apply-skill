// 基础筛选：读 profile.json 的规则，对采集结果做第一轮过滤
// 用法: node filter.js [--data data] [--profile profile.json]
// 输出: <data>/candidates.json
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
const EX = P.exclude || {};

// 薪资解析："15-30K·14薪" → {lo:15,hi:30,monthly:true}
function parseSalary(s) {
  const t = String(s || '');
  if (/元\/(天|时|次)|天\/元|小时/.test(t)) {
    const m = t.match(/(\d+)-(\d+)/);
    return { lo: m ? +m[1] : 0, hi: m ? +m[2] : 0, monthly: false, raw: t };
  }
  const m = t.match(/(\d+)-(\d+)\s*K/i);
  if (m) return { lo: +m[1], hi: +m[2], monthly: true, raw: t };
  const single = t.match(/(\d+)\s*K/i);
  if (single) return { lo: +single[1], hi: +single[1], monthly: true, raw: t };
  return { lo: 0, hi: 0, monthly: /月/.test(t) || !t, raw: t };
}

// 合并数据目录下所有采集文件
const files = fs.readdirSync(DATA).filter(f => /^q.*\.json$/i.test(f));
if (!files.length) {
  console.error(DATA + ' 下没有采集文件（q*.json）');
  process.exit(2);
}

const map = new Map();
files.forEach(f => {
  let d;
  try { d = JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return; }
  (d.jobs || []).forEach(j => { if (j && j.id) map.set(j.id, j); });
});

const all = [...map.values()];
const reasons = {};
const bump = k => { reasons[k] = (reasons[k] || 0) + 1; };
const pass = [];

for (const j of all) {
  const s = parseSalary(j.salary);
  j.lo = s.lo; j.hi = s.hi; j.monthly = s.monthly;

  if (P.salary && P.salary.requireMonthly && !s.monthly) { bump('非月薪'); continue; }
  // 兼容两种写法：15 表示 15K，15000 表示 15000 元
  const norm = v => (Number.isFinite(v) && v > 1000 ? v / 1000 : v);
  if (s.monthly) {
    // 月薪：按 salary.min / max（K）过滤
    const min = P.salary && Number.isFinite(P.salary.min) ? norm(P.salary.min) : null;
    const max = P.salary && Number.isFinite(P.salary.max) ? norm(P.salary.max) : null;
    if (min !== null && s.lo > 0 && s.lo < min) { bump('下限<' + min + 'K'); continue; }
    if (max !== null && s.hi > 0 && s.hi > max) { bump('上限>' + max + 'K'); continue; }
  } else {
    // 日薪/时薪：不套用 K 区间，只按可选的 salary.dailyMin / dailyMax（元/天）过滤，未配置则不过滤金额
    const dmin = P.salary && Number.isFinite(P.salary.dailyMin) ? P.salary.dailyMin : null;
    const dmax = P.salary && Number.isFinite(P.salary.dailyMax) ? P.salary.dailyMax : null;
    if (dmin !== null && s.lo > 0 && s.lo < dmin) { bump('日薪<' + dmin + '元/天'); continue; }
    if (dmax !== null && s.hi > 0 && s.hi > dmax) { bump('日薪>' + dmax + '元/天'); continue; }
  }

  if ((EX.jobType || []).some(k => (j.name + j.exp).includes(k))) { bump('兼职/实习/应届'); continue; }
  if ((P.cities || []).length && !P.cities.some(c => (j.city || '').includes(c))) { bump('城市不符'); continue; }
  if ((EX.degree || []).some(k => (j.edu || '').includes(k))) { bump('学历不符'); continue; }
  if ((EX.stack || []).some(k => ((j.skills || '') + (j.name || '')).toLowerCase().includes(k.toLowerCase()))) { bump('技能栈排除'); continue; }
  if ((EX.titleKeywords || []).some(k => (j.name || '').includes(k))) { bump('标题关键词排除'); continue; }
  if ((EX.roles || []).some(k => (j.name || '').includes(k))) { bump('非研发岗'); continue; }
  if ((P.blacklist && P.blacklist.companies || []).some(k => ((j.brand || '') + (j.name || '')).includes(k))) { bump('黑名单'); continue; }

  // 正向必需条件：require.titleKeywords 非空时，标题/经验/标签必须命中至少一个（用来表达「只要实习」这类需求）
  const reqKws = (P.require && P.require.titleKeywords) || [];
  if (reqKws.length && !reqKws.some(k => ((j.name || '') + ' ' + (j.exp || '') + ' ' + (j.labels || '')).includes(k))) { bump('未命中必需关键词'); continue; }

  pass.push(j);
}

fs.writeFileSync(path.join(DATA, 'candidates.json'), JSON.stringify(pass), 'utf8');

console.log('采集去重：' + all.length);
console.log('通过筛选：' + pass.length);
const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 12);
if (top.length) {
  console.log('淘汰原因：');
  top.forEach(([k, v]) => console.log('  ' + k + '  ' + v));
}
console.log('已写入 ' + path.join(DATA, 'candidates.json'));
