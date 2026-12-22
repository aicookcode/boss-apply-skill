# boss-apply-skill

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

WorkBuddy 技能：在已登录的 BOSS 直聘会话里自动化批量采集岗位、筛选、收藏、投递。

面向一次几十到上百个岗位的批量操作。单个岗位手动点更快，用不上它。

## 前置条件

WorkBuddy 的内置浏览器默认不开远程调试端口，必须**带参数重启一次**。没做这一步，任何脚本都连不上。

0. **Node.js 22 或更高**：脚本用内置 WebSocket 直连调试端口，不需要 `npm install`。
1. **登录一次**：在 WorkBuddy 右侧内置浏览器里打开 BOSS 直聘并完成登录。登录状态存在本地配置里，重启后正常情况下都会保持存在。
2. **完全退出 WorkBuddy**：包括托盘图标右键退出。只点窗口关闭不够——进程还在的话，新命令会复用旧进程，端口不会开。
3. **带参数启动**：

   ```bash
   WorkBuddyAI-app.exe --remote-debugging-port=9222
   ```

   用完整路径调用。启动后会弹出新的 WorkBuddy 窗口，**这个命令行窗口不要关**，关掉进程就退出了。

4. **验证端口**：

   ```bash
   curl http://127.0.0.1:9222/json/version
   ```

   返回含 `webSocketDebuggerUrl` 的 JSON 就成功了。连不上说明端口没开，回到第 2 步检查是否真的退干净了。

端口不固定，换端口用环境变量 `CDP_PORT` 同步给脚本。

## 使用

**第一步：安装技能**

把仓库放进 WorkBuddy 的技能目录 `~/.workbuddy-ai/skills/`：

```bash
git clone https://github.com/aicookcode/boss-apply-skill.git ~/.workbuddy-ai/skills/boss-apply-skill
```

或者直接对 WorkBuddy 说「安装 https://github.com/aicookcode/boss-apply-skill 这个技能」，让它自己装。

**第二步：用自然语言说需求**

装好之后不需要配置任何东西，说清楚要多少、什么方向就行。

批量收藏：

> 根据我的投递和收藏记录，筛选最新岗位，收藏 100 个

> 收藏 60 个 AI Agent 应用开发岗位，上海杭州，15-30K

批量投递：

> 把收藏夹里的岗位按顺序投 60 个

> 投递 150 个

数量、城市、薪资、方向都可以在话里说，不说就按收藏和投递记录推断。

**操作间隔**

为防止触发平台风控，每条操作之间间隔不低于 60 秒，默认即 60 秒。不要调低。

## 为什么不是普通的浏览器自动化

常规方案（Playwright / Puppeteer）会新启动一个浏览器实例：临时配置目录里没有 cookie，启动参数还带 `--enable-automation`，`navigator.webdriver` 为 true。BOSS 的风控把这种组合判定为新设备，于是跳登录；登录过程又改变指纹，回首页再被判一次，形成循环重定向。

本技能走的是另一条路——**它不新开浏览器，也不去操作浏览器界面，而是复用 WorkBuddy 右侧内置浏览器已经登录的会话状态**。通过 WebSocket 直连调试 9222 端口拿到标签页的控制权，然后在页面里直接执行程序：调接口、读状态、触发点击，都是代码在跑，不是模拟鼠标在界面上点。因为沿用同一个会话，`Cookie`、`User-Agent`、`Sec-CH-UA` 与人工操作时逐字节一致，风控侧看不出差异。

![常规方案与本方案的流程对比](docs/why-cdp.svg)

真正拉开差距的是**操作方式**。模拟界面要等渲染、要对弹窗时序、页面一改版就失效；程序化操作直接读写页面状态，一次函数调用完成一个动作，单步耗时从秒级压到毫秒级，相差约百倍。

### 为什么必须带参数重启

因为连接的前提是**能访问到进程的端口**，而 Workbuddy 桌面端默认不开远程调试端口。没有 `--remote-debugging-port=9222` 时，这个进程根本不监听 9222，`/json/list` 连不上，任何外部程序都无从接入。

这个参数只能在启动时传，进程起来之后加不上去，所以要退掉 WorkBuddy，再用命令行带参数重启一次。

## 它不会替你做的

- 不会新建浏览器实例，必须有一个已登录的浏览器在跑
- **不会跳过收藏直接投递**，`apply.js` 只从收藏夹取岗位
- 不会把收藏和投递合成一步，两个命令分别执行
- 不会突破平台每日 150 次沟通上限
- 不会并发操作，所有动作串行，间隔不低于 60 秒

## 风险提示

自动化操作招聘平台存在账号风控风险。调试端口只应监听 `127.0.0.1`，不要绑定 `0.0.0.0`——那等于把登录态开放给局域网。使用前请自行评估。

## 结构

```
SKILL.md                     流程 / 红线 / 故障表
scripts/cdp.js               CDP 连接层
scripts/profile.js           画像推断（本地日志 / 站点沟通记录 / 收藏夹，支持任意行业）
scripts/crawl.js             采集（单个关键词）
scripts/crawlrun.js          批量采集 → 筛选 → 选岗（一条命令）
scripts/filter.js            筛选
scripts/select.js            打分与配额
scripts/fav.js               批量收藏
scripts/apply.js             批量投递
references/selectors.md      页面选择器与弹窗特征
references/api.md            接口与限流阈值
references/pitfalls.md       22 个实际踩过的坑
references/profile-schema.md 规则字段语义
docs/why-cdp.svg              README 里的流程对比图
```

实现细节、红线与故障处理见 [SKILL.md](SKILL.md)。

## 许可证

[MIT](LICENSE)。可自由使用、修改、分发、商用，保留版权声明即可。软件按现状提供，不附带任何担保——用它自动化操作招聘平台的风险由使用者自行承担。
