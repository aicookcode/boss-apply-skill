# 规则文件结构（供 agent 读写，不对用户暴露）

规则存在 `data/profile.json`。**用户不需要打开、也不需要知道这个文件。** agent 负责写入，用户只用自然语言描述。

## 字段语义（容易搞反，务必注意）

`exclude` 下的所有字段都是**排除列表**：命中任意一条即淘汰。

所以只能填「不想要的」。把「本科」填进 `exclude.degree`，含义是「不要要求本科学历的岗位」，与「我要本科可投」正好相反。同理 `exclude.jobType: ["全职"]` 会淘汰所有岗位。

## 结构

```json
{
  "cities": ["上海", "杭州"],
  "salary": { "min": 15, "max": 40, "requireMonthly": true, "dailyMin": null, "dailyMax": null },
  "directions": { "方向A": 50, "方向B": 50 },
  "classify": { "方向A": ["关键词1", "关键词2"], "方向B": ["关键词3"] },
  "queries": ["方向A 关键词", "方向B 关键词"],
  "require": { "titleKeywords": [] },
  "exclude": {
    "degree": ["硕士", "博士"],
    "stack": ["Golang"],
    "titleKeywords": ["Java"],
    "jobType": ["兼职", "实习", "应届", "在校"],
    "roles": ["产品经理", "销售", "测试工程师"]
  },
  "blacklist": { "companies": [] },
  "quota": { "daily": 150, "perCompany": 2, "intervalSec": 60 },
  "weights": { "directionMatch": 40, "salaryFit": 25, "companyScale": 15, "freshness": 20 }
}
```

| 字段 | 作用 | 空值含义 |
|---|---|---|
| `cities` | 目标城市，filter 按此过滤；采集仍用全国，避免逐个城市码采集 | 空表示不限城市 |
| `salary.min` / `max` | **月薪**区间，单位 K；写 15000 会被自动换算成 15。只作用于月薪岗位 | null 表示不限 |
| `salary.requireMonthly` | 是否排除日薪/时薪岗位；`--infer` 发现样本含日薪/时薪会自动设为 false | — |
| `salary.dailyMin` / `dailyMax` | 日薪/时薪岗位的区间，单位 元/天；只作用于非月薪岗位 | null 表示不按金额过滤 |
| `queries` | 批量采集（`crawlrun.js`）优先使用的搜索词，由 agent 写「方向+阶段」组合词 | 空则退回 `classify` 关键词 |
| `require.titleKeywords` | 正向必需条件：标题/经验/标签命中任一才保留（如只要实习） | 空表示不限制 |
| `directions` | 方向名 → 配额权重 | 空表示不限制方向，按分数取 |
| `classify` | 方向名 → 标题关键词，按顺序匹配，先命中先归类 | 空表示不分类，全部归入「全部」 |
| `exclude.*` | 排除列表 | 空表示不排除 |
| `blacklist.companies` | 公司名包含即永久排除，收藏与投递两道都拦 | 空表示无黑名单 |
| `quota.daily` | 每日投递上限，平台限制 150 | — |
| `quota.perCompany` | 单公司最多投几个 | — |
| `quota.intervalSec` | 动作间隔秒数，不低于 60 | — |

## 把用户的话翻译成规则

| 用户说 | 写入 |
|---|---|
| 只要 15K 以上，别超过 40K | `salary.min = 15`, `salary.max = 40` |
| 硕士博士的岗位别推 | `exclude.degree = ["硕士","博士"]` |
| 不要 Golang | `exclude.stack = ["Golang"]` |
| 不要纯 Java 的 | `exclude.titleKeywords = ["Java"]` |
| 兼职实习应届都不要 | `exclude.jobType = ["兼职","实习","应届","在校"]` |
| 不要产品、销售、测试 | `exclude.roles = ["产品经理","销售","测试工程师"]` |
| 全国都行 | `cities = []` |
| 只看上海杭州 | `cities = ["上海","杭州"]` |
| 某某外包公司别再推 | `blacklist.companies = ["某某外包"]` |
| 主要做 Agent 和全栈，各一半 | `directions = {"Agent":50,"全栈":50}`，并补 `classify` |

## 不同求职阶段/类型的写法

求职阶段/类型不是代码分支，只是上面这些普通参数的组合。按用户口述写，不要只认「实习」一种：

| 用户说 | 写入 |
|---|---|
| 大三/大四找实习 | `require.titleKeywords = ["实习"]`；`salary.requireMonthly = false`（`--infer` 会自动判断，手写时注意别留 true）；`salary.min/max` 留空或只填月薪区间；`exclude.jobType` **不要**填 实习/在校/应届；`queries` 写「方向+实习」组合词，如 `AI Agent 实习`、`前端开发实习` |
| 应届校招 | `exclude.jobType` 不要填 应届/在校；`require.titleKeywords` 留空（或按平台标题写 `["校招"]`）；`queries` 用方向词即可 |
| 社招跳槽 | 默认即可；`salary.requireMonthly` 通常为 true，`salary.min/max` 按口述写；`queries` 用方向词 |
| 找兼职 | `require.titleKeywords = ["兼职"]`；`salary.requireMonthly = false`；`exclude.jobType` 不要填 兼职 |
| 转行/换方向 | `directions`/`classify` 写新方向关键词，`queries` 写新方向词；`exclude` 里把不想要的旧技术栈/岗位类型列上 |
| 只要某些关键词（如「远程」「双休」） | 同样用 `require.titleKeywords`（命中标题/经验/标签任一即可） |

`--infer` 的数据来源优先级：本地投递日志（≥5 条）→ 本地收藏日志（≥5 条）→ 站点沟通记录（`/web/geek/chat`，会逐个点开会话读标题/薪资/城市，**会把会话标为已读**，默认最多 40 条，`--chat N` 调整）→ 站点收藏夹（前 3 页）。样本含日薪/时薪时自动 `requireMonthly=false`，K 区间只按月薪样本计算。

## 写入后的动作

1. `node scripts/profile.js --show` 打印当前规则（含必需关键词、采集关键词、日薪设置）
2. 用一两句话把规则复述给用户确认
3. 确认后再跑 filter / select

## 自动推断的结果怎么处理

`profile.js --infer` 只写 `salary`、`cities` 和 `_inferred`，方向与排除项留空。它还会打印高频标题词。

这些词是从样本标题里自动学出来的，**不限于技术岗**：先剥掉标题末尾的职级词（工程师/设计师/经理/专员…），再统计剩余部分的 2-5 字片段与英文词。内置的领域词表只作为技术岗的先验加权，其他行业完全靠自动学习。

agent 需要：
1. 依据高频词归纳 2-4 个 `directions`，写出对应 `classify` 关键词
2. 结合用户历史排除项补 `exclude`（用户没提过的不要擅自加）
3. `--show` 复核

推断的可信度：本地投递日志 > 本地收藏日志 > 站点收藏夹。收藏夹里常有随手点的无关岗位，直接采信会让画像越跑越偏。
