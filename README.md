# boss-apply-skill

WorkBuddy 技能：在已登录的 BOSS 直聘会话里批量采集岗位、筛选、收藏、投递。

**零配置** —— 用户只用自然语言说需求（「投 60 个 AI 应用开发的岗位，上海杭州，15-30K」），规则由 agent 写进运行时配置，不需要打开或编辑任何文件。

## 为什么不是普通的浏览器自动化

常见的 Playwright / Puppeteer 方案会**新启动一个浏览器**，临时配置目录里没有 cookie，还带 `--enable-automation` 标记。BOSS 的风控会判定为新设备，于是跳登录 → 登录后指纹又变 → 再跳验证，形成循环重定向。

本技能反过来：**附着到你已经登录的那个浏览器**，通过 CDP 复用现有标签页。请求头、cookie、设备指纹与手动点击完全一致，风控侧看不到差异。

代价是必须在启动时开调试端口：

```
WorkBuddyAI-app.exe --remote-debugging-port=9222
```

端口不固定，换端口用环境变量 `CDP_PORT` 同步。

## 快速开始

```bash
node scripts/cdp.js "location.href"          # 先确认能连上
node scripts/profile.js --infer              # 从收藏/投递记录推断意向
node scripts/crawl.js --query "<关键词>" --from 1 --to 3 --out data/q0.json
node scripts/filter.js                       # 按规则过滤
node scripts/select.js --limit 60            # 打分 + 配额
node scripts/fav.js --limit 60 --interval 60
node scripts/apply.js --limit 60 --interval 60
```

详细流程、红线、故障处理见 [SKILL.md](SKILL.md)。

## 它不会替你做的

- 不会新建浏览器实例，必须有一个已登录的浏览器在跑
- 不会突破平台每日 150 次沟通上限
- 不会并发操作，所有动作串行，间隔不低于 60 秒

## 风险提示

自动化操作招聘平台存在账号风控风险。调试端口只应监听 `127.0.0.1`，不要绑定 `0.0.0.0`——那等于把登录态开放给局域网。使用前请自行评估。

## 结构

```
SKILL.md                     流程 / 红线 / 故障表
scripts/cdp.js               CDP 连接层
scripts/profile.js           画像推断（支持任意行业）
scripts/crawl.js             采集
scripts/filter.js            筛选
scripts/select.js            打分与配额
scripts/fav.js               批量收藏
scripts/apply.js             批量投递
references/selectors.md      页面选择器与弹窗特征
references/api.md            接口与限流阈值
references/pitfalls.md       12 个实际踩过的坑
references/profile-schema.md 规则字段语义
```
