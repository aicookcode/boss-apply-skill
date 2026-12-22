---
name: boss-apply-skill
description: This skill should be used when automating BOSS直聘 (zhipin.com) job hunting — inferring the user's job intent from their favorites and applications, crawling job listings, bulk-favoriting positions, and bulk-applying under the daily contact quota. Trigger phrases include 自动投递, 批量收藏岗位, BOSS直聘自动化, 求职投递脚本, 批量投递简历, 帮我自动投简历.
agent_created: true
license: MIT
---

# BOSS 直聘批量投递

在已登录的浏览器会话里完成：确定求职规则 → 采集岗位 → 筛选 → 打分排序 → 批量收藏 → 按收藏顺序批量投递。

## 两条不可让步的原则

**一、用户不配置任何文件。** 规则由 agent 写进 `data/profile.json`，用户只用自然语言说需求，或者干脆不说——直接从他的收藏和投递记录里推断。不要让用户打开、编辑、甚至知道这个文件的存在。用户要看规则时，跑 `node scripts/profile.js --show` 把结果念给他听。

**二、复用已登录的浏览器，不新建实例。** 新建浏览器因为没有会话 cookie 和真实指纹，会被风控判定为新设备，导致循环重定向。这是本技能与普通 Playwright 方案的根本区别。

## 前置条件（先验证，缺一不可）

1. 浏览器带调试端口启动：`WorkBuddyAI-app.exe --remote-debugging-port=9222`
   端口不固定，换端口用环境变量 `CDP_PORT` 同步。
2. 该浏览器已登录目标站点并保持登录态。
3. Node 可用，命令在技能根目录执行。

验证：

```bash
node scripts/cdp.js "JSON.stringify({url:location.href,vis:document.visibilityState})"
```

- `NO_TARGET`：端口上没有该站点标签页，先在浏览器里打开一次
- 连接被拒：端口没开，检查启动参数

## 步骤 1：确定规则

三选一，按用户当下的表达方式决定，**不要反问他填表**。

**情况 A：用户直接说了条件**

把话翻译成规则写入 `data/profile.json`。字段语义见 `references/profile-schema.md`，特别注意 `exclude` 系列是排除列表，只能填「不想要的」。

```bash
node scripts/profile.js --reset    # 先清成平台默认
# 然后由 agent 写入 data/profile.json
node scripts/profile.js --show     # 复核
```

**情况 B：用户没提条件，只说要找工作**

直接推断：

```bash
node scripts/profile.js --infer
```

按信号强弱依次取：本地投递日志 → 本地收藏日志 → 站点沟通记录（会逐个点开会话读标题/薪资/城市，可能把这些会话标为已读；默认最多 40 条，`--chat N` 可调）→ 站点收藏夹。它会写出 `salary`（含 `requireMonthly`，样本含日薪/时薪时自动关闭）、`cities`，并打印高频标题词。

拿到高频词后 agent 需要补完：归纳 2-4 个方向写进 `directions` 和 `classify`，用户没提过的排除项不要擅自加。

**不同求职阶段/类型**（实习、校招、社招、兼职、转行等）不是代码分支，而是 `profile.json` 里的参数组合：`require.titleKeywords`（正向必需关键词，如只要实习）、`salary.requireMonthly` / `dailyMin` / `dailyMax`、`exclude.jobType`、`queries`（采集关键词）。写法对照表见 `references/profile-schema.md`。用户说找实习时特别注意：不要把「实习/在校/应届」写进 `exclude.jobType`，也不要保留 `salary.requireMonthly: true` 或用 K 区间卡日薪岗。

**情况 C：先推断，再让用户补**

推荐做法。先 `--infer`，把结果念给用户（「按你最近投的 148 个岗位看，集中在上海/杭州，15-30K，方向是 Agent 和全栈，对吗？」），再按他的修正补写。

**无论哪种情况，写完都要 `--show` 复核，并用一两句话复述给用户确认。** 规则错了后面全错，这一步不能省。

## 数量怎么定

**数量是运行时参数，不是技能内容。不要为了改数量去改脚本。**

用户说多少就传多少，直接映射到 `--limit`：

| 用户说 | 执行 |
|---|---|
| 收藏 30 个岗位 | `select.js --limit 30` 然后 `fav.js --limit 30` |
| 投递 60 个岗位 | `apply.js --limit 60`，不足时按差额报告 |
| 收藏 50、投递 30 | `fav.js --limit 50`，`apply.js --limit 30`（只消化前 30 个） |
| 收藏 30、投递 60 | 照做，但收藏夹必须有 60 个存量，否则报差额 |
| 每天投 80 个 | 把 `quota.daily` 改成 80，之后每次 `apply.js` 不传 `--limit` 也按 80 走 |
| 没说数量 | 默认 150，即平台每日上限 |

三条规则：

1. **收藏数量和投递数量互相独立，可以不等。** 投递从收藏夹里取，取多少由 `apply.js --limit` 决定，与这次收藏了多少无关——收藏夹里可能有历史遗留的岗位。常见用法是「多收藏、少投递」，第二天不采集也有存货。
2. **收藏不足时脚本会报差额。** 目标 60 个但收藏夹只剩 40 个，会输出「目标 60 个，实际投递 40 个：收藏夹已没有可投的岗位，差 20 个」并提示补收藏流程。把这个差额原样告诉用户，不要自行编造或跳过。
3. **`select --limit` 和 `fav --limit` 要一致**。筛出 30 个却让收藏跑 60，收藏会在第 30 个之后报「清单已处理完」。

另外两条平台约束：

- **投递不能超过当日剩余额度**。平台每日 150 次，超了弹「今日沟通次数已用完」，脚本正常停止并说明差多少。
- **收藏没有平台上限**，只有投递有。

只有一种情况才写进 `data/profile.json`：用户说「以后每天都按这个数」。临时的一次性数量一律走命令行参数。

## 步骤 2：采集

```bash
node scripts/crawl.js --query "<关键词1>" --from 1 --to 3 --out data/q0.json
node scripts/crawl.js --query "<关键词2>" --from 1 --to 3 --out data/q1.json
```

关键词从步骤 1 的方向里取。每个词一条命令，**每批最多 3 页**，脚本内部会先重载搜索页重置计数。

覆盖关键词比翻页更重要：8-16 个近义词各取前 3 页，远好于单个词翻 10 页。要最新岗位就只取前 2 页。

也可以一条命令跑完步骤 2-4（采集 → 筛选 → 选岗）：

```bash
node scripts/crawlrun.js --queries "AI Agent,智能体开发,AI全栈" --pages 3 --limit <数量>
```

不传 `--queries` 时优先用 `profile.json` 的 `queries`，没有则取 `classify` 的关键词（去重、最多 16 个）；默认先清掉 `data/` 下旧的 `q*.json`，加 `--keep` 保留。关键词之间自动间隔 700ms，不并发。

## 步骤 3：筛选

```bash
node scripts/filter.js
```

按规则过滤薪资、学历、技能栈、岗位类型、非研发岗、黑名单，输出 `data/candidates.json`，并打印各条淘汰原因的数量。若通过数为 0，说明规则写反了或过严，回步骤 1 调整。

## 步骤 4：打分与配额

```bash
node scripts/select.js --limit <数量>
```

输出 `data/shortlist.json`。执行后**逐条核对**：方向分布、城市分布、薪资区间、有没有明显不相关的岗位混进来。

发现混入非目标岗位时，回步骤 1 收紧排除项，重跑 3-4，不要手动删条目——下次还会出现。

## 步骤 5：收藏

```bash
node scripts/fav.js --limit <数量> --interval 60
```

点「感兴趣」。已收藏过的跳过不计数，职位关闭的记入 `closed` 并跳过，未确认的按 `attempts` 最多重试 3 次。状态存 `data/fav_state.json`，中断后重跑接着来。页面出现登录失效或验证码时立即中止（`LOGIN` / `VERIFY`），不会把验证页当成失败去重试。

## 步骤 6：投递

```bash
node scripts/apply.js --limit <数量> --interval 60
```

从收藏夹第一条开始：进详情 → 点「立即沟通」→ 关弹窗 → 确认变「继续沟通」→ 取消收藏 → 下一个。

必须先收藏后投递，脚本按收藏夹顺序取岗位，投递成功会自动取消收藏，收藏夹相当于待办队列。

## 红线（不可协商）

| 红线 | 原因 |
|---|---|
| 动作间隔不低于 60 秒 | 压缩间隔会导致掉登录，已实际发生 |
| 单次页面加载内请求不超过 5 页 | 超过返回 `code=37`，继续请求会掉登录 |
| 详情页严格串行，不并发 | 并发是最快的封号方式 |
| 出现掉登录/验证页立即停止 | 重试只会加重风控 |
| 黑名单在收藏和投递两道都拦 | 单点拦截会漏 |
| 日上限按自然日 0 点重置计算 | 跨 0 点的运行要分段统计 |

## 自检与故障

| 现象 | 处理 |
|---|---|
| `NO_TARGET` | 端口上没有该站点标签页：内置浏览器里重新打开 zhipin.com 并确认已登录后重跑（见 pitfalls 第 21 条） |
| 实习/兼职岗位全被筛掉 | 检查 `salary.requireMonthly` 是否为 false、`salary.min/max` 是否误套日薪、`require.titleKeywords` 是否写对、`exclude.jobType` 是否误填了实习/在校（见 pitfalls 第 22 条） |
| 收藏中止 `VERIFY` | 页面出现验证码/滑块：请用户在浏览器里手动完成验证后重跑，不要连着重试 |
| 收藏中止 `LOGIN` | 登录已失效：请用户重新登录后重跑 |
| 接口返回 HTML | 被重定向到登录页，停止并请用户重新登录 |
| `code=37` | 限流，停止本批，重载页面后继续 |
| 大量「未确认」重试 | 页面不可见导致渲染帧暂停，让浏览器面板保持打开；已内置原地重试（最多 2 次点击） |
| 单轮卡住数分钟 | CDP 超时（10 秒）+ 连续超时提前返回，见 `references/pitfalls.md` 第 13 条 |
| 收藏夹读不到条目 | 异步渲染未完成，等待重试，不要判定为空 |
| 同一岗位反复出现 | 取消收藏失败，检查 `done` 是否记录成功 |
| 筛选结果为 0 | 排除项语义写反，见 `references/profile-schema.md` |

细节见 `references/pitfalls.md`，选择器见 `references/selectors.md`，接口与限流见 `references/api.md`。

## 使用边界

- 仅驱动用户自己的浏览器、自己的账号
- 调试端口只应监听 `127.0.0.1`，不要绑定 `0.0.0.0`
- 自动化操作有账号风控风险，执行前应告知用户
- 走的是站内私有接口，注意使用条款
