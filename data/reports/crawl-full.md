# Crawler v2 Full Pool & Canada Candidates Report

> 生成时间：2026-12-14 | 分支：`feat/crawler-v2` | Provider：`qwen-cn` / `qwen-flash`（非思考模式）
> 所有结果均写入 `data/review/<id>.json`，**未执行任何自动 approve**。

---

## 1. 全量运行总览

| 批次 | 目标数 | 成功写入 `data/review/` | 失败（404/403/超时等） | Token 消耗 | 实际费用 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Pilot（20 条） | 20 | 18 | 2 | 95,174 | `$0.0050` |
| 加拿大候选（`candidates.csv`） | 25 | 15 | 10 | 74,966 | `$0.0038` |
| HS 池 Batch A | 125 | 103 | 22 | 523,212 | `$0.0253` |
| HS 池 Batch B（含重试） | 148 | 96 | 52 | 478,130 | `$0.0239` |
| **合计（去重后 v2 Review）** | **294** | **232**（217 HS + 15 加拿大新候选） | **62** | **1,171,482** | **`$0.0580`** |

- **累计抓取页面**：**1,482 页**（`fetch`: **1,347**、`browser` Playwright 渲染: **108**、`pdf`: **27**）。
- **起止日期覆盖**：`dates.start` **134 条**、`dates.end` **137 条**、同时有起止日期 **126 条**。

---

## 2. 全量字段覆盖率（232 条 v2 Review）

| 字段 | `high`（规则与 LLM 一致） | `medium`（单方命中） | `conflict`（冲突保留双方） |
| --- | ---: | ---: | ---: |
| `fee_type` | **53** | 91 | 15 |
| `app_deadline` | **39** | 52 | 57 |
| `grades` | **28** | 78 | 33 |
| `total_weeks` | **25** | 63 | 5 |
| `citizenship` | **23** | 24 | 5 |
| `international_ok` | **12** | 54 | 0 |
| `hours_per_week` | **9** | 10 | 0 |
| `start` | **7** | 127 | 11 |
| `app_open` | **5** | 118 | 11 |
| `end` | 0 | 137 | 0 |
| `selectivity` | 0 | 140 | 0 |
| `outputs` | 0 | 96 | 0 |
| `aid` | 0 | 92 | 0 |
| `cost` | 0 | 57 | 0 |
| `city` | 0 | 45 | 0 |
| `residential` | 0 | 42 | 0 |
| `sessions_per_week` | 0 | 5 | 0 |
| `discontinued` | 0 | 5 | 0 |
| `acceptance_rate` | 0 | 4 | 0 |

---

## 3. Gate 推进潜力与优先审核建议

- **Gate 1（申请窗口 + 费用）**：已有 **12 条**双字段全 `high`（可直接 `npm run review -- approve <id> --high`），共 **105 条**具备完整 `medium+high` 窗口与费用。
- **Gate 3（加拿大覆盖 ≥ 20）**：`data/seed/candidates.csv` 已扩充至 25 条官方候选，其中 **15 条**已完成 v2 抽取待审核（`university-of-toronto-youth-summer-program-med-ysp`、`mcgill-summer-academy`、`carleton-university-virtual-ventures`、`ja-canada-company-program`、`ualberta-wisest-summer-research-program`、`forum-for-young-canadians` 等），审核通过后即可使加拿大 HS 覆盖接近 20 条门槛。
- **Gate 4（在家免费 ≥ 10）**：共有 **67 条**抽到带引文的 `fee_type: "free"`。
- **附带发现**：`simmons_summer_research_program` 与 `simons-summer-research` 为 Stony Brook 同一项目的疑似重复条目，建议后续在 `build-data.ts` 合并。

### 建议最先执行 `approve <id> --high` 的 12 条（Gate 1 双字段 `high` 就绪）
1. `cosmos`（5 `high`，起止 `2027-07-05` ~ `2027-07-31`）
2. `shad-canada`（5 `high`，起止 `2027-07-04` ~ `2027-07-30`）
3. `carnegie_mellon_cs_scholars`（5 `high`）
4. `nist-high-school-ship`（4 `high`）
5. `lbnl-experiences-in-research`（4 `high`）
6. `ciee-fellowship-intern`（4 `high`）
7. `navy-seap`（3 `high`）
8. `teams_tsa`（3 `high`，起止 `2027-01-13` ~ `2027-02-20`）
9. `blue_ocean_competition`（2 `high`，起止 `2027-04-05` ~ `2027-05-04`）
10. `telluride_association_summer_seminar`（2 `high`）
11. `adroit-prizes-poetry-prose`（2 `high`）
12. `first-canada-robotics`（2 `high`）
