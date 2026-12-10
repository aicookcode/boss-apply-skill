# 站内接口与限流

> 这些是站内私有接口，不是开放 API。仅用于已登录会话内的批量读取，注意使用条款风险。

## 搜索岗位列表

```
GET /wapi/zpgeek/search/joblist.json
  ?scene=1
  &query=<关键词，需 encodeURIComponent>
  &city=<城市码，100010000 = 全国>
  &page=<页码，从 1 开始>
  &pageSize=<每页条数，常用 30>
```

必须带 `credentials: 'include'` 和请求头 `x-requested-with: XMLHttpRequest`。

返回结构（节选）：

```js
{
  code: 0,
  zpData: {
    totalCount: 300,
    jobList: [{
      encryptJobId, jobName, salaryDesc, cityName, areaDistrict,
      jobExperience, jobDegree, brandName, brandIndustry,
      brandScaleName, brandStageName, jobLabels, skills,
      securityId, bossName, bossTitle
    }]
  }
}
```

字段映射见 `scripts/crawl.js` 的 PULL 表达式。

## 限流规则（重要）

| 现象 | 含义 | 处理 |
|---|---|---|
| `code: 0` | 正常 | |
| `code: 37` | 单次页面加载内请求过多 | 停止本批，重载页面后继续 |
| 返回 HTML 而非 JSON | 被重定向到登录/验证页 | 立即停止，人工确认登录态 |
| 账号被踢下线 | 短时间内请求量过大 | 只能等，不要重试 |

**安全阈值**：单次页面加载后最多 5 页；实际按 3 页一批，批间 `Page.navigate` 重载搜索页重置计数。每页之间间隔 450ms。

曾经的做法是一次连发 40 个请求，结果账号直接掉登录。不要贪快。

## 分页上限

`totalCount` 常被限制在 300，即 10 页（pageSize=30）。要更多结果只能换关键词，不能翻到第 11 页。

## 采集策略

关键词覆盖比翻页更深更重要。同一批采集用 8-16 个近义关键词，各取前 3 页，去重后的有效岗位数远多于单个关键词翻 10 页。

第 4 页之后多为较早发布的岗位，若要「最新岗位」应优先取前 2 页。
