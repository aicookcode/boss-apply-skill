# 规则文件结构（供 agent 读写，不对用户暴露）

规则存在 `data/profile.json`。**用户不需要打开、也不需要知道这个文件。** agent 负责写入，用户只用自然语言描述。

## 字段语义（容易搞反，务必注意）

`exclude` 下的所有字段都是**排除列表**：命中任意一条即淘汰。

所以只能填「不想要的」。把「本科」填进 `exclude.degree`，含义是「不要要求本科学历的岗位」，与「我要本科可投」正好相反。同理 `exclude.jobType: ["全职"]` 会淘汰所有岗位。

## 结构

```json
{
  "cities": ["上海", "杭州"],
  "salary": { "min": 15, "max": 40, "requireMonthly": true },
  "directions": { "方向A": 50, "方向B": 50 },
  "classify": { "方向A": ["关键词1", "关键词2"], "方向B": ["关键词3"] },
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
| `salary.min` / `max` | 月薪区间，单位 K；写 15000 会被自动换算成 15 | null 表示不限 |
| `salary.requireMonthly` | 是否排除日薪/时薪岗位 | — |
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

## 写入后的动作

1. `node scripts/profile.js --show` 打印当前规则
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
