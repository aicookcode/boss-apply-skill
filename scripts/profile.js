// 画像：从行为推断，或由 agent 依据用户口述写入。用户不需要打开任何文件。
// 用法:
//   node profile.js --infer          从本地日志/收藏夹推断，写出 data/profile.json
//   node profile.js --show           以可读形式打印当前规则
//   node profile.js --reset          清空为平台默认（仅保留配额），规则全部留空
//
// 推断优先级：本地投递日志 > 本地收藏日志 > 站点收藏夹
const fs = require('fs');
const path = require('path');
const { connect, sleep } = require('./cdp');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.resolve(ROOT, process.env.BOSS_DATA || 'data');
const PROFILE = path.join(DATA, 'profile.json');

const argv = process.argv.slice(2);
const has = k => argv.includes('--' + k);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i === -1 ? d : argv[i + 1]; };

// 平台默认：只放平台侧硬约束，不含任何个人偏好
const DEFAULTS = {
  _note: '由 agent 维护，不要手工编辑。规则来源：用户口述 或 profile.js --infer 推断。',
  cities: [],
  salary: { min: null, max: null, requireMonthly: true },
  directions: {},
  classify: {},
  exclude: { degree: [], stack: [], titleKeywords: [], jobType: [], roles: [] },
  blacklist: { companies: [] },
  quota: { daily: 150, perCompany: 2, intervalSec: 60 },
  weights: { directionMatch: 40, salaryFit: 25, companyScale: 15, freshness: 20 }
};

fs.mkdirSync(DATA, { recursive: true });

function readJSONL(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(l => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

// ---- --reset ----
if (has('reset')) {
  fs.writeFileSync(PROFILE, JSON.stringify(DEFAULTS, null, 2), 'utf8');
  console.log('已重置为平台默认：' + PROFILE);
  console.log('规则全空，需要 --infer 或由 agent 依据用户描述写入。');
  process.exit(0);
}

// ---- --show ----
if (has('show')) {
  if (!fs.existsSync(PROFILE)) { console.log('还没有 profile.json，先执行 --infer 或让 agent 写入。'); process.exit(0); }
  const p = JSON.parse(fs.readFileSync(PROFILE, 'utf8'));
  const line = (k, v) => console.log('  ' + k + ': ' + (Array.isArray(v) && v.length ? v.join('、') : '（未设置）'));
  const s = p.salary || {};
  console.log('薪资: ' + (s.min || s.max ? (s.min || '?') + 'K - ' + (s.max || '?') + 'K' : '（未设置）'));
  line('城市', p.cities);
  console.log('方向配额: ' + (Object.keys(p.directions || {}).length ? JSON.stringify(p.directions) : '（未设置，不限制方向）'));
  const ex = p.exclude || {};
  ['degree', 'stack', 'titleKeywords', 'jobType', 'roles'].forEach(k => line('排除·' + k, ex[k]));
  line('黑名单', (p.blacklist || {}).companies);
  if (p._inferred) console.log('推断来源: ' + p._inferred.source + ' @ ' + p._inferred.at);
  process.exit(0);
}

// ---- --infer ----
if (!has('infer')) {
  console.log('用法: node profile.js --infer | --show | --reset');
  process.exit(0);
}

const PAGES = Number(arg('pages', 3));

function pct(arr, q) {
  if (!arr.length) return null;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * q))];
}

function salaryOf(s) {
  const t = String(s || '');
  if (/元\/(天|时)/.test(t)) return null;
  const m = t.match(/(\d+)-(\d+)\s*K/i);
  if (m) return [Number(m[1]), Number(m[2])];
  const one = t.match(/(\d+)\s*K/i);
  if (one) return [Number(one[1]), Number(one[1])];
  return null;
}

// 标题关键词：用领域词表匹配，比中文分词可靠得多
const LEXICON = [
  'Agent', '智能体', '大模型', 'LLM', 'RAG', 'AI', 'AIGC', 'Copilot',
  '全栈', '前端', '后端', '服务端', '移动端', 'iOS', 'Android', '小程序',
  'Java', 'Python', 'Golang', 'Go', 'Node', 'React', 'Vue', 'TypeScript',
  '算法', '数据', '大数据', '平台', '架构', '微服务', '云原生', 'DevOps',
  '应用开发', '应用', '开发', '研发', '嵌入式', '测试', '运维', '安全'
];
// 关键词提取：以样本里自动学到的词为主，LEXICON 只作为技术岗的先验加权。
// 不依赖中文分词库，任何行业都能用。
const PRIOR = [
  'Agent', '智能体', '大模型', 'LLM', 'RAG', 'AI', 'AIGC', 'Copilot',
  '全栈', '前端', '后端', '服务端', '移动端', 'iOS', 'Android', '小程序',
  'Java', 'Python', 'Golang', 'Go', 'Node', 'React', 'Vue', 'TypeScript',
  '算法', '数据', '大数据', '平台', '架构', '微服务', '云原生', 'DevOps',
  '应用开发', '应用', '开发', '研发', '嵌入式', '测试', '运维', '安全'
];

// 职级/职能后缀，出现在几乎每个标题里，不含行业信息
const SUFFIX_WORDS = ['工程师', '设计师', '专员', '经理', '主管', '总监', '助理', '负责人', '主任', '组长',
  '专家', '顾问', '代表', '实习', '全职', '兼职', '高级', '资深', '初级', '中级', '首席', '招聘',
  '岗位', '方向', '相关', '优先', '以上', '经验', '要求', '任职', '职责', '工作', '公司', '团队', '项目', '业务', '管理', '支持'];

const SUFFIX = new RegExp('^(' + SUFFIX_WORDS.join('|') + ')$');

// 剥掉标题末尾的职级词，剩下的才是行业信息
function stripSuffix(title) {
  let t = String(title || '').trim();
  for (let i = 0; i < 2; i++) {
    const hit = SUFFIX_WORDS.find(w => t.endsWith(w) && t.length > w.length);
    if (!hit) break;
    t = t.slice(0, -hit.length).trim();
  }
  return t;
}

// 生成 2-4 字中文片段与英文词
function ngrams(text) {
  const t = String(text || '');
  const out = [];
  for (const seg of t.match(/[\u4e00-\u9fa5]+/g) || []) {
    for (let len = 2; len <= 5; len++) {
      for (let i = 0; i + len <= seg.length; i++) out.push(seg.slice(i, i + len));
    }
  }
  for (const w of t.match(/[A-Za-z][A-Za-z0-9.+#]{1,15}/g) || []) out.push(w);
  return out;
}

// 跨样本统计，返回 [{term, count}]，按频次降序
function learnTerms(samples) {
  const cnt = {};
  samples.forEach(s => {
    const core = stripSuffix(s.title || s.text);
    const seen = new Set(ngrams(core));
    seen.forEach(w => { cnt[w] = (cnt[w] || 0) + 1; });
  });

  // 先验词加权：命中 PRIOR 的额外 +1，保证技术岗术语不被噪声挤掉
  PRIOR.forEach(w => {
    if (cnt[w] !== undefined) cnt[w] += 1;
  });

  const minCount = samples.length >= 10 ? 2 : 1;
  let terms = Object.entries(cnt)
    .filter(([w, c]) => c >= minCount && w.length >= 2 && !SUFFIX.test(w));

  // 去掉被更长同频词包含的短片段（保留信息量更大的那个）
  const snapshot = terms.slice();
  terms = terms.filter(([w, c]) => !snapshot.some(([w2, c2]) =>
    w2 !== w && w2.length > w.length && w2.includes(w) && c2 >= c
  ));

  return terms.sort((a, b) => b[1] - a[1]).slice(0, 20).map(([term, count]) => ({ term, count }));
}

const CITY_RE = /^(北京|上海|广州|深圳|杭州|成都|武汉|南京|苏州|西安|长沙|郑州|重庆|天津|合肥|福州|厦门|宁波|青岛|济南|大连|沈阳|东莞|佛山|无锡|南昌|昆明|贵阳|石家庄|太原|哈尔滨|长春|南宁|海口|兰州|乌鲁木齐|呼和浩特|银川|西宁|拉萨|珠海|中山|惠州|温州|嘉兴|绍兴|台州|金华|泉州|常州|南通|徐州|扬州|盐城|烟台|潍坊|临沂|洛阳|襄阳|宜昌|芜湖|蚌埠|绵阳|德阳|宜宾|柳州|桂林|三亚)/;

function cityFromText(t) {
  const parts = String(t || '').split('|');
  for (const p of parts) {
    const s = p.replace(/[\[\]]/g, '').trim();
    if (CITY_RE.test(s)) return s.split('·')[0];
  }
  return '';
}

(async () => {
  const samples = [];
  let source = '';

  // Tier 1：本地投递日志（最强信号）
  const applied = readJSONL(path.join(DATA, 'apply_log.jsonl')).filter(x => x.applied);
  if (applied.length >= 5) {
    source = '本地投递日志（' + applied.length + ' 条）';
    applied.forEach(x => {
      const parts = String(x.txt || '').split('|');
      samples.push({
        text: x.txt || '',
        title: parts[3] || '',
        city: cityFromText(x.txt)
      });
    });
  }

  // Tier 2：本地收藏日志
  if (!samples.length) {
    const favs = readJSONL(path.join(DATA, 'fav_log.jsonl'));
    if (favs.length >= 5) {
      source = '本地收藏日志（' + favs.length + ' 条）';
      favs.forEach(x => samples.push({
        text: (x.name || '') + ' ' + (x.salary || '') + ' ' + (x.city || ''),
        title: x.name || '', city: x.city || '', salary: x.salary
      }));
    }
  }

  // Tier 3：站点收藏夹
  if (!samples.length) {
    console.log('本地没有日志，改从站点收藏夹推断…');
    const C = await connect('zhipin.com');
    const seen = new Map();
    for (let p = 1; p <= PAGES; p++) {
      await C.nav('https://www.zhipin.com/web/geek/recommend?tab=4&sub=1&page=' + p + '&tag=4', 3200);
      const raw = await C.evalx(`(() => {
        const out = [];
        document.querySelectorAll('a[href*="job_detail"]').forEach(a => {
          const m = a.href.match(/job_detail\\/([A-Za-z0-9_-]+)\\.html/);
          if (!m) return;
          const card = a.closest('li') || a.parentElement;
          const txt = (card ? card.innerText : a.innerText).replace(/\\n/g, '|');
          out.push({ id: m[1], txt });
        });
        return JSON.stringify(out);
      })()`);
      let arr = [];
      try { arr = JSON.parse(raw); } catch {}
      arr.forEach(o => { if (!seen.has(o.id)) seen.set(o.id, o); });
      await sleep(1200);
    }
    C.close();
    if (!seen.size) {
      console.log('收藏夹为空，无法推断。请让用户用一句话描述求职意向。');
      process.exitCode = 1;
      return;
    }
    source = '站点收藏夹（' + seen.size + ' 条）';
    [...seen.values()].forEach(o => {
      const parts = String(o.txt).split('|').filter(Boolean);
      samples.push({
        text: o.txt,
        title: parts.find(s => /工程师|开发|架构|专家|经理|运营|产品|设计/.test(s)) || '',
        city: (parts.find(s => /^(北京|上海|深圳|杭州|广州|成都|武汉|南京|苏州|西安|长沙|郑州|重庆|天津|合肥|福州|厦门|宁波|青岛|济南|大连|沈阳|东莞|佛山)/.test(s)) || '').split('·')[0]
      });
    });
  }

  console.log('样本来源：' + source + '，共 ' + samples.length + ' 条\n');

  const bands = samples.map(s => salaryOf(s.salary || s.text)).filter(Boolean);
  const min = pct(bands.map(b => b[0]), 0.15);
  const max = pct(bands.map(b => b[1]), 0.85);

  const cityCount = {};
  samples.forEach(s => { if (s.city) cityCount[s.city] = (cityCount[s.city] || 0) + 1; });
  const cityTop = Object.entries(cityCount).sort((a, b) => b[1] - a[1]);
  const cityMax = cityTop.length ? cityTop[0][1] : 0;
  const cities = cityTop.filter(([, n]) => n >= Math.max(2, cityMax * 0.15)).map(([c]) => c);

  const topWords = learnTerms(samples);

  const profile = JSON.parse(JSON.stringify(DEFAULTS));
  profile.salary.min = min;
  profile.salary.max = max;
  profile.cities = cities;
  profile._inferred = { source, samples: samples.length, at: new Date().toISOString() };

  fs.writeFileSync(PROFILE, JSON.stringify(profile, null, 2), 'utf8');

  console.log('薪资区间建议：' + (min || '?') + 'K - ' + (max || '?') + 'K（15%/85% 分位）');
  console.log('城市建议：' + (cities.length ? cities.join('、') : '（样本分散，未收敛）'));
  console.log('\n高频标题词（用来归纳方向）:');
  topWords.forEach(({ term, count }) => console.log('  ' + term + ' × ' + count));
  console.log('\n已写入 ' + PROFILE + '（仅含薪资与城市，方向与排除项留空）');
  console.log('下一步：由 agent 依据高频词归纳 directions/classify，并按用户描述补 exclude，');
  console.log('        然后执行 node profile.js --show 复核。');
})().catch(e => { console.error('FATAL ' + (e && e.message)); process.exitCode = 1; });
