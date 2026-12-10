// 采集：调用站内搜索接口分页拉岗位
// 用法: node crawl.js --query "AI Agent" --from 1 --to 3 --out data/q0.json [--city 100010000]
//
// 限流规则（必须遵守）：
//   单次加载页面后最多请求 5 页；超过会返回 code=37，继续请求会掉登录。
//   本脚本每批最多 3 页，且开始前会重载搜索页重置计数。
const fs = require('fs');
const path = require('path');
const { connect, sleep } = require('./cdp');

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i === -1 ? d : argv[i + 1]; };

const QUERY = arg('query', '');
const FROM = Number(arg('from', 1));
const TO = Number(arg('to', 3));
const CITY = arg('city', '100010000'); // 100010000 = 全国
const PAGE_SIZE = Number(arg('pagesize', 30));
const OUT = arg('out', '');
const MAX_PAGES_PER_LOAD = 5;

if (!QUERY) { console.error('必须提供 --query'); process.exit(2); }
if (TO - FROM + 1 > MAX_PAGES_PER_LOAD) {
  console.error('单批最多 ' + MAX_PAGES_PER_LOAD + ' 页，请拆批执行');
  process.exit(2);
}

const PULL = (from, to) => `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const all = []; let total = null, ok = 0, fails = 0;
  for (let p = ${from}; p <= ${to}; p++) {
    const url = '/wapi/zpgeek/search/joblist.json?scene=1&query=' + encodeURIComponent(${JSON.stringify(QUERY)}) +
      '&city=${CITY}&page=' + p + '&pageSize=${PAGE_SIZE}';
    let o = null;
    try {
      const r = await fetch(url, { credentials: 'include', headers: { 'x-requested-with': 'XMLHttpRequest' } });
      o = JSON.parse(await r.text());
    } catch (e) { fails++; await sleep(1500); continue; }
    if (!o || o.code !== 0 || !o.zpData) { fails++; await sleep(1000); continue; }
    ok++; total = o.zpData.totalCount;
    for (const j of (o.zpData.jobList || [])) {
      all.push({
        id: j.encryptJobId, name: j.jobName, salary: j.salaryDesc,
        city: j.cityName, area: j.areaDistrict, biz: j.businessZones,
        exp: j.jobExperience, edu: j.jobDegree,
        brand: j.brandName, industry: j.brandIndustry,
        scale: j.brandScaleName, stage: j.brandStageName,
        labels: (j.jobLabels || []).join('/'),
        skills: (j.skills || []).join('/'),
        boss: (j.bossName || '') + (j.bossTitle ? ' ' + j.bossTitle : '')
      });
    }
    await sleep(450);
  }
  return JSON.stringify({ query: ${JSON.stringify(QUERY)}, from: ${from}, to: ${to}, total, ok, fails, jobs: all });
})()`;

(async () => {
  const C = await connect('zhipin.com');
  // 重载搜索页，重置接口计数
  await C.nav('https://www.zhipin.com/web/geek/job?query=' + encodeURIComponent(QUERY) + '&city=' + CITY, 3500);

  const raw = await C.evalx(PULL(FROM, TO));
  const d = JSON.parse(raw);
  C.close();

  if (d.fails > 0 && d.ok === 0) {
    console.error('全部失败，可能触发限流或掉登录。停止，不要重试。');
    process.exitCode = 1;
    return;
  }

  if (OUT) {
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(d), 'utf8');
  }
  console.log(`${d.query} 第 ${d.from}-${d.to} 页 | 成功 ${d.ok} 失败 ${d.fails} | 结果总数 ${d.total} | 抓到 ${d.jobs.length} 条`);
  if (OUT) console.log('已写入 ' + OUT);
})().catch(e => { console.error('FATAL ' + (e && e.message)); process.exitCode = 1; });
