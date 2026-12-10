# 页面选择器与弹窗特征

> 选择器会随站点改版失效。失效时不要猜，用 `cdp.js` 探页面结构重新确认：
> `node scripts/cdp.js "document.querySelector('h1').innerText"`

## 详情页

| 元素 | 选择器 | 说明 |
|---|---|---|
| 沟通按钮 | `a.btn-startchat` | **页面上有两个**，必须选 `offsetParent !== null` 的那个，隐藏的那个点了没反应 |
| 沟通按钮·未投递 | 文本「立即沟通」 | |
| 沟通按钮·已投递 | 文本「继续沟通」 | 出现这个说明投递成功 |
| 收藏按钮 | `a.btn-interest` | 文本「感兴趣」= 未收藏；「已感兴趣」/「取消」= 已收藏 |
| 职位标题 | `h1` | |
| 职位已关闭 | 正文含「职位已关闭」「该职位已下线」「停止招聘」 | |

## 弹窗

两个已知弹窗都用同一个确认按钮：

```
span.btn.btn-sure
```

| 弹窗 | 触发时机 | 处理 |
|---|---|---|
| 工作经历不匹配 | 点击「立即沟通」后，简历与岗位要求不符 | 点确认继续投递 |
| 温馨提示：今日沟通次数 | 接近或达到每日上限 | 点确认；文案里的「还剩 N 次」可用于判断余额 |

兜底：找不到 `span.btn.btn-sure` 时，查找可见的「好」「我知道了」「确定」。

## 列表页

| 页面 | URL |
|---|---|
| 收藏夹 | `/web/geek/recommend?tab=4&sub=1&page=1&tag=4` |
| 沟通过 | `/web/geek/recommend?tab=1&tag=5` |
| 已投递 | `/web/geek/recommend?tab=2&tag=3` |
| 搜索结果 | `/web/geek/job?query=<关键词>&city=<城市码>` |

列表项：`a[href*="job_detail"]`，jobId 正则 `job_detail/([A-Za-z0-9_-]+)\.html`。

**注意**：jobId 里含 `_` 和 `-`，正则写成 `[a-z0-9]+` 会漏掉大量岗位，表现为「找不到链接」或详情页超时。

## 页面状态自检

```js
JSON.stringify({
  vis: document.visibilityState,   // hidden 表示面板被关，渲染帧会暂停
  w: window.innerWidth,            // 0 表示未参与布局
  h: window.innerHeight
})
```

面板关闭时视口为 `0×0`、`requestAnimationFrame` 停止，Vue 类页面的按钮状态切换会延迟，表现为需要重试 2-3 次才确认成功。让页面保持可见能显著降低重试率。
