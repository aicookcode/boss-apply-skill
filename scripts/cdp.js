// CDP 底座：附着到已登录的浏览器，不新建浏览器实例
// 端口通过环境变量 CDP_PORT 配置，默认 9222
// CLI: node cdp.js <表达式|文件.js> [url包含的子串] [--nav URL]
const http = require('http');
const fs = require('fs');

const PORT = Number(process.env.CDP_PORT || 9222);
const BASE = 'http://127.0.0.1:' + PORT;

function getJSON(url) {
  return new Promise((res, rej) => {
    const req = http.get(url, r => {
      let b = '';
      r.on('data', c => (b += c));
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    });
    req.on('error', rej);
    req.setTimeout(8000, () => req.destroy(new Error('timeout')));
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 列出所有可附着目标
async function listTargets() {
  return getJSON(BASE + '/json/list');
}

// 浏览器版本与 UA，可用于自检是否连对了进程
async function version() {
  return getJSON(BASE + '/json/version');
}

// 连接一个已存在的 page target，返回操作句柄
// match: URL 子串；找不到时抛 NO_TARGET
async function connect(match = 'zhipin.com') {
  const targets = await listTargets();
  const t = targets.filter(x => x.type === 'page').find(x => x.url.includes(match));
  if (!t) {
    const list = targets.filter(x => x.type === 'page').map(x => x.url.slice(0, 80)).join('\n  ');
    throw new Error('NO_TARGET 端口 ' + PORT + ' 上没有匹配 "' + match + '" 的标签页。当前 page:\n  ' + list);
  }

  const ws = new WebSocket(t.webSocketDebuggerUrl);
  let id = 1;
  const pending = new Map();

  ws.addEventListener('message', ev => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });

  const send = (method, params = {}, timeoutMs = 10000) => new Promise((resolve, reject) => {
    const i = id++;
    // 10 秒超时：页面导航/渲染卡住时不再无限挂起
    const timer = setTimeout(() => {
      if (pending.has(i)) { pending.delete(i); reject(new Error('CDP_TIMEOUT ' + method)); }
    }, timeoutMs);
    pending.set(i, m => { clearTimeout(timer); resolve(m); });
    try { ws.send(JSON.stringify({ id: i, method, params })); }
    catch (e) { clearTimeout(timer); pending.delete(i); reject(e); }
  });

  await new Promise((r, j) => {
    ws.addEventListener('open', r);
    ws.addEventListener('error', j);
  });

  await send('Page.enable');
  // 注意：不要 send('Runtime.enable')。在 WorkBuddy 5.12.5 内置浏览器里开启 Runtime 域后，
  // 对标签页 Page.navigate 会导致该标签页被直接关闭（WS close、target 消失），见 pitfalls.md 第 18 条

  // 执行 JS。userGesture 必须为 true，否则点击不算真实手势，
  // 页面上的按钮状态切换和弹窗可能不触发
  const evalx = async expr => {
    let r;
    try {
      r = await send('Runtime.evaluate', {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
    } catch (e) {
      if (/CDP_TIMEOUT/.test(e.message || '')) return null; // 超时按「未就绪」处理，调用方会重试/重连
      throw e;
    }
    const rr = r.result || {};
    if (rr.exceptionDetails) {
      const d = JSON.stringify(rr.exceptionDetails).slice(0, 400);
      throw new Error('EVAL_EXCEPTION ' + d);
    }
    return rr.result ? rr.result.value : undefined;
  };

  const evalJSON = async expr => {
    const raw = await evalx(expr);
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch { return null; }
  };

  const nav = async (url, wait = 2500) => {
    await send('Page.navigate', { url });
    await sleep(wait);
  };

  const close = () => ws.close();

  return { send, evalx, evalJSON, nav, close, target: t };
}

// 轮询直到条件返回真值，用于等页面渲染完成
async function waitFor(C, expr, { tries = 15, gap = 1000 } = {}) {
  for (let i = 0; i < tries; i++) {
    const v = await C.evalJSON(expr);
    if (v) return v;
    await sleep(gap);
  }
  return null;
}

module.exports = { PORT, BASE, getJSON, listTargets, version, connect, waitFor, sleep };

// ---- CLI ----
if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    let navUrl = null;
    const nIdx = args.indexOf('--nav');
    if (nIdx !== -1) { navUrl = args[nIdx + 1]; args.splice(nIdx, 2); }

    const src = args[0];
    const match = args[1] || 'zhipin.com';
    if (!src) { console.error('用法: node cdp.js <表达式|文件.js> [url子串] [--nav URL]'); process.exit(2); }

    const expr = fs.existsSync(src) ? fs.readFileSync(src, 'utf8') : src;
    const C = await connect(match);
    if (navUrl) await C.nav(navUrl, 3500);
    const v = await C.evalx(expr);
    console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
    C.close();
    setTimeout(() => process.exit(0), 50);
  })().catch(e => {
    console.error('FATAL ' + (e && e.message));
    process.exitCode = 1;
  });
}
