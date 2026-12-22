# 踩过的坑

按出现频率排序。每条都是实际运行时踩到并修复的。

## 1. 循环重定向

**现象**：一进站就跳登录，登进去又被弹回登录页，反复。

**原因**：用了新启动的浏览器实例（Playwright/Puppeteer 默认行为），临时 `user-data-dir` 里没有 cookie，且带 `--enable-automation` 让 `navigator.webdriver === true`，UA 可能含 `HeadlessChrome`。风控判定为新设备。

**解法**：附着到已登录的浏览器，复用现有标签页。见 `scripts/cdp.js`。

排查清单：

| 现象 | 原因 |
|---|---|
| 跳 `/web/user/?ka=header-login` | 无有效会话 cookie |
| 跳 `/web/user/safe/verify` | 指纹/UA 被判异常 |
| 接口返回 HTML 而非 JSON | 已被重定向 |
| 用着用着突然掉登录 | 并发多标签或清过 storage |

## 2. 请求过快被踢下线

一次连发约 40 个详情/列表请求，账号直接退出登录。

**解法**：单次页面加载内最多 5 页，按 3 页一批，批间重载页面。动作之间 60 秒。不要为了赶进度压缩间隔。

## 3. jobId 正则漏字符

写成 `job_detail/([a-z0-9]+)\.html` 会漏掉含 `_` 和 `-` 的 ID（占比很高），表现为大量「找不到链接」「详情页超时」。

**正确**：`job_detail/([A-Za-z0-9_-]+)\.html`

## 4. 两个沟通按钮

详情页有两个 `a.btn-startchat`，一个是隐藏的占位。点第一个经常没反应。

**正确**：`[...document.querySelectorAll('a.btn-startchat')].find(x => x.offsetParent !== null)`

同理适用于 `a.btn-interest`。

## 5. 弹窗未处理导致重复投递

「工作经历不匹配」和「温馨提示」两个弹窗不关掉，页面状态不变，脚本以为失败而重试，同一个岗位被点多次，浪费额度。

**解法**：点击后固定执行一次确认（`span.btn.btn-sure`，最多 3 次），再读取按钮状态判断是否真的成功。

## 6. 面板关闭导致按钮状态延迟

内置浏览器面板被关掉时，`document.visibilityState === 'hidden'`、视口 `0×0`，Chromium 暂停 `requestAnimationFrame`。Vue 渲染的按钮状态切换会延迟，脚本轮询时看到还是旧状态。

**解法**：保持页面可见；或者把重试次数放宽到 3 次并留足 1 秒间隔。

## 7. Electron 不支持新建标签页

`Target.createTarget` 和 `GET /json/new` 在 Electron 里都不可用。只能复用已有标签页。

**副作用**：侧边栏切换标签会销毁 webview target，需要重新连接并按 about:blank 重建。

## 8. 过早判定「收藏夹为空」

收藏列表是异步渲染的，页面 `load` 完成后还要等 `a.btn-interest` 出现。直接读会得到 0 条。

**解法**：轮询最多 8 次、每次间隔 1 秒，等到元素出现再判断。

## 9. 跨 0 点的额度混淆

每日沟通上限 150 次，按自然日 0 点重置。一次运行如果跨过 0 点，前后两段分别计入两天，统计时会误判「今天还剩很多」。

**解法**：按 `t >= 当日 00:00` 过滤日志再算余额。

## 10. 用收藏夹反推画像会自我强化

收藏夹里可能混入随手点的无关岗位。如果程序自动从收藏学习，错误会一轮轮放大——第一次混进几个视频岗，下一轮就会推更多视频岗。

**解法**：推断只作为建议值，必须人工确认。「已投递」比「收藏」可靠得多，因为那是用真实额度投票过的。

## 11. 死循环：已沟通过的岗位仍在收藏夹

投递成功但取消收藏失败，下一轮又从收藏夹第一条取到它，反复投同一个。

**解法**：状态文件记录 `done`，遇到 `done` 里的 id 直接取消收藏并跳过；详情页显示「继续沟通」时也要取消收藏后跳过。

## 12. stdout 被截断

Node 脚本用 `process.exit()` 会丢掉未刷新的输出。

**解法**：用 `process.exitCode = 1`，让进程自然退出。

## 13. CDP 请求无超时导致整轮卡死

`send()` 发出的请求如果浏览器不响应（页面正在导航、渲染进程卡住），Promise 会一直挂起。轮询循环叠加上 20 秒超时 × 25 次，一次卡死就是 9 分钟，整个时间窗口被吃光。

**解法**：`send()` 固定 10 秒超时并 reject；`evalx` 超时返回 `null`；等待渲染的循环连续超时 2 次就直接返回，由主循环重连。

## 14. 点击无响应被误判为弹窗问题

投递失败时如果记录到 `dlg=[]`、按钮始终停在「立即沟通」，不是弹窗文案不命中，而是点击后页面没有响应。干等 25 秒再进下一轮（60 秒间隔 + 重新导航）代价太大。

**解法**：连续 3 次状态不变即判失败；在同一详情页直接再点一次「立即沟通」（最多 2 次点击），不用等下一轮。

## 15. 附着到 WorkBuddy 自身界面 target 把主窗口带跑

CDP 的 `/json/list` 里除了 zhipin.com 标签页，还有 WorkBuddy 自己的渲染进程 `file:///.../app.asar/renderer/index.html`。如果连接逻辑在找不到 zhipin 标签页时回退到「任意 file:// / about:blank 页面」，就会把这个主窗口导航到 BOSS 直聘，界面直接白掉/卡在「加载中」，而且脚本还会一直对着它重试。

**解法**：选 target 时显式排除 `app.asar` / `renderer/index.html`；找不到 zhipin.com 标签页就抛 `NO_TARGET` 并停止本轮，提示先在内置浏览器打开 zhipin.com。

## 16. 同一公司同一岗位换个岗位ID重复出现

BOSS 上同一家公司同一个岗位可能重新发布，岗位ID 不同但公司+标题完全一样。只按岗位ID去重挡不住，用户会收到两次投递。

**解法**：选岗时按「公司+标题」（去空格、标点、括号后小写）二次去重：与 `apply_log.jsonl` 里已投递记录的原文做双包含匹配，与 `fav_log.jsonl` 里已收藏的（公司+标题）比对，候选池内部同公司同标题只保留分数最高的一个。skill 的 `scripts/select.js` 与本地工具的 `select.js` 均已实现。

## 17. 收藏页未加载完时误把推荐流当收藏列表

`/web/geek/recommend?tab=4&sub=1&page=1&tag=4` 首屏会先渲染默认推荐流，推荐卡片和收藏卡片同为 `ul.user-jobs-ul`、都有 `a.btn-like` 和 `a.name`。只判断「列表里有没有卡片/有没有点赞按钮」会在收藏页切换完成前命中推荐卡片，导致投递的是推荐岗位而不是收藏岗位。

**解法**：只认按钮文案为「取消感兴趣」的卡片（收藏页卡片专属）；没有这类卡片且页面 URL 含 `tab=4` 时判定收藏夹无可投岗位。本地 `tools/apply.js` 与 skill `scripts/apply.js` 均已按此修改。

## 18. 开启 Runtime 域后 Page.navigate 会把标签页弄没

在 WorkBuddy 5.12.5 内置浏览器里，CDP 连接后如果先 `Runtime.enable` 再 `Page.navigate`，标签页会立刻被关闭（websocket 收到 close、`/json/list` 里该页面 target 消失），后续所有请求 10 秒超时，脚本报「收藏页无响应 / NO_TARGET」。只发 `Page.enable`（不开 Runtime 域）时导航正常、标签页一直存活。

**解法**：连接时只 `await send('Page.enable')`，不要发 `Runtime.enable`；`Runtime.evaluate` 无需开启 Runtime 域即可使用。本地 `tools/apply.js`、`fav2.js`、`crawlrun.js` 与 skill `scripts/cdp.js` 均已移除。

## 19. 每日硬上限弹窗被当成普通提示，失败岗位被误移出收藏夹

BOSS 用满每日 150 次沟通后，点「立即沟通」会弹「您已达到沟通上限 您今天已与150位BOSS沟通，休息一下，明天再来」。如果弹窗确认逻辑只按「好/确定/已与…」匹配，会把这条硬上限当普通提示点掉，接着原地重试 2 次、判失败、取消收藏并移出收藏夹，把还能投的岗位白白消耗掉（每 3 分钟毁 1 个）。

**解法**：轮询时先检测硬上限文案（`已达到沟通上限|今天已与N位BOSS沟通，休息一下|次数已达上限`），命中立即以 `QUOTA/LIMIT` 中止本轮，不计失败、不取消收藏。本地 `tools/apply.js` 与 skill `scripts/apply.js` 均已实现。

## 20. 验证码页被当成「未确认」重试 / 「安全验证」文案误报

**现象 A**：详情页弹出滑块或极验验证时，收藏脚本只看到按钮没变成「取消感兴趣」，按「未确认」重试 3 次后把岗位跳过；验证不解决，后续每个岗位都会继续撞。
**现象 B**：正常岗位的职位描述里出现「安全验证平台」之类字样，被文案正则误判为验证码页，收藏直接中止。

**解法**：`verify` 判定同时看可见的验证码 DOM 元素（`.geetest_panel,.geetest_holder,#nc_1_wrapper,.nc-container,[class*=captcha],[class*=verify-wrap],[class*=verify-slider]`）和窄文案（`请完成安全验证|拖动滑块|滑动验证|请完成验证`）；命中立即以 `VERIFY` 中止本轮，不计失败、不跳过该岗位，等用户手动完成验证后重跑。本地 `tools/fav2.js` 与 skill `scripts/fav.js` 均已实现。

## 21. 标签页丢失（NO_TARGET）的恢复

**现象**：WorkBuddy 重启、内置浏览器面板关闭或长时间空闲后，`/json/list` 里 zhipin.com 标签页消失，脚本报 `NO_TARGET`。

**原因**：Electron 不支持 CDP `Target.createTarget` / `GET /json/new`（见第 7 条）；另外第 18 条的 `Runtime.enable` 也会让标签页被关闭。

**解法**：在内置浏览器（或让 agent 用浏览器工具）重新打开 `https://www.zhipin.com/web/geek/recommend?tab=4&sub=1` 并确认已登录，直接重跑脚本即可，无需改代码。

## 22. 日薪/时薪岗位被月薪规则整批误杀；画像只读收藏夹

**现象 A**：找实习/兼职的用户，岗位多是「150-200元/天」。默认 `salary.requireMonthly: true` 会把它们全当「非月薪」淘汰；即使关了，`salary.min/max`（单位 K）也会把 `200` 当 200K，按「上限>40K」淘汰。
**现象 B**：新用户本地没有日志，`profile.js --infer` 原来只读站点收藏夹；「已经投递/沟通过」这个更强的信号拿不到。

**解法**：`filter.js` 里月薪才套 `salary.min/max`，日薪/时薪走可选的 `salary.dailyMin/dailyMax`（元/天），未配置则不过滤金额；新增正向条件 `require.titleKeywords`（标题/经验/标签命中任一才保留）。`profile.js --infer` 样本含日薪/时薪时自动 `requireMonthly=false`，K 区间只按月薪样本算；新增「站点沟通记录」Tier（只访问 `/web/geek/chat`，逐个点开会话读标题/薪资/城市，会把会话标为已读，`--chat N` 控制条数，默认 40）。求职阶段用 `require.titleKeywords` / `queries` / `salary.*` / `exclude.jobType` 等普通参数表达，代码里不写死「实习」。
