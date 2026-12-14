# Crawler v2 Pilot Report (20 High-School Programs)

> 执行时间：2026-12-14 | 分支：`feat/crawler-v2` | Provider：`qwen-cn` / `qwen-flash`（非思考模式）
> 所有结果均写入 `data/review/<id>.json`，**未执行自动 approve**。

---

## 1. 抓取统计（按记录与方式）

20 条 pilot（加拿大 5 + 大厂 5 + 高优高中项目 10）共成功 **18 条**、失败 **2 条**；累计抓取 **123 个页面**（`fetch`: 122、`browser`: 0、`pdf`: 1）。

| # | id | 分组 | 抓到页数 | fetch | browser | pdf | high | medium | conflict | Gate 1 就绪 (`--high`) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `shad-canada` | 加拿大 | 7 | 7 | 0 | 0 | 5 | 8 | 1 | **Yes**（window + fee） |
| 2 | `first-canada-robotics` | 加拿大 | 7 | 7 | 0 | 0 | 2 | 3 | 1 | **Yes**（window + fee） |
| 3 | `waterloo-cemc-contests` | 加拿大 | 7 | 7 | 0 | 0 | 0 | 7 | 1 | medium 有 window + cost |
| 4 | `perimeter-institute-issyp` | 加拿大 | 0 | 0 | 0 | 0 | — | — | — | 失败（HTTP 403） |
| 5 | `shopify-dev-degree` | 加拿大 | 7 | 7 | 0 | 0 | 1 | 12 | 0 | medium 有 window + fee |
| 6 | `amazon-future-engineer` | 大厂 | 7 | 7 | 0 | 0 | 1 | 7 | 2 | `high`: `total_weeks` |
| 7 | `apple-student-internships` | 大厂 | 7 | 7 | 0 | 0 | 0 | 4 | 0 | medium 有 window + fee |
| 8 | `bankofamerica_student_program` | 大厂 | 7 | 7 | 0 | 0 | 2 | 4 | 2 | `high`: `hours_per_week`, `total_weeks` |
| 9 | `microsoft-discovery-program` | 大厂 | 5 | 5 | 0 | 0 | 0 | 9 | 1 | medium 有 window + fee |
| 10 | `lockheed-martin-high-school` | 大厂 | 7 | 6 | 0 | 1 | 0 | 1 | 0 | 仅规则命中 1 字段 |
| 11 | `bow-seat-ocean-awareness-contest` | 高优高中 | 0 | 0 | 0 | 0 | — | — | — | 失败（HTTP 404） |
| 12 | `natgeo-slingshot-challenge` | 高优高中 | 7 | 7 | 0 | 0 | 0 | 3 | 0 | medium 有 window + fee |
| 13 | `toshiba_exploravision` | 高优高中 | 7 | 7 | 0 | 0 | 1 | 6 | 2 | `high`: `app_deadline` |
| 14 | `breakthrough-junior-challenge` | 高优高中 | 7 | 7 | 0 | 0 | 0 | 5 | 1 | medium 有 fee |
| 15 | `american_computer_science_league` | 高优高中 | 7 | 7 | 0 | 0 | 0 | 5 | 1 | medium 有 fee |
| 16 | `bennington-young-writers-awards` | 高优高中 | 7 | 7 | 0 | 0 | 2 | 10 | 2 | `high`: `start`, `end`? / `total_weeks` |
| 17 | `foyle-young-poets-award` | 高优高中 | 7 | 7 | 0 | 0 | 0 | 3 | 0 | medium 有 window + fee |
| 18 | `carnegie_mellon_cs_scholars` | 高优高中 | 7 | 7 | 0 | 0 | 5 | 6 | 2 | **Yes**（window + fee） |
| 19 | `cosmos` | 高优高中 | 7 | 7 | 0 | 0 | 5 | 8 | 1 | **Yes**（window + fee） |
| 20 | `broad-summer-scholars-program` | 高优高中 | 7 | 7 | 0 | 0 | 3 | 10 | 1 | `high`: `app_deadline` + `total_weeks` |

---

## 2. 各字段覆盖率（18 条成功记录）

| 字段 | 规则命中 | LLM 命中 | 两者一致 (`high`) | 单方命中 (`medium`) | 冲突 (`conflict`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `app_deadline` | 11 | 15 | **6** | 4 | 5 |
| `app_open` | 2 | 12 | **2** | 10 | 0 |
| `start` | 6 | 14 | **3** | 8 | 3 |
| `end` | 0 | 13 | 0 | 13 | 0 |
| `fee_type` | 7 | 16 | **4** | 9 | 3 |
| `cost` | 0 | 6 | 0 | 6 | 0 |
| `aid` | 0 | 9 | 0 | 9 | 0 |
| `total_weeks` | 5 | 10 | **5** | 5 | 0 |
| `hours_per_week` | 2 | 2 | **2** | 0 | 0 |
| `sessions_per_week` | 0 | 2 | 0 | 2 | 0 |
| `grades` | 6 | 10 | **1** | 4 | 5 |
| `citizenship` | 5 | 8 | **3** | 3 | 2 |
| `international_ok` | 1 | 7 | **1** | 6 | 0 |
| `selectivity` | 0 | 13 | 0 | 13 | 0 |
| `residential` | 0 | 5 | 0 | 5 | 0 |
| `city` | 0 | 5 | 0 | 5 | 0 |
| `outputs` | 0 | 8 | 0 | 8 | 0 |
| `discontinued` | 0 | 1 | 0 | 1 | 0 |

---

## 3. 冲突列表（共 18 处，均已保留在 `evidence` 中待人工裁决）

| id | 字段 | 规则提取值 | LLM 提取值 | 常见原因 |
| --- | --- | --- | --- | --- |
| `shad-canada` | `grades` | `[6,7,8,9,10,11,12]` | `[10,11]` | 子页 FAQ 提到 K-12/初中，主申请页为 10-11 |
| `first-canada-robotics` | `start` | `"2027-01-06"` | `"2027-07-04"` | 不同子页（Kickoff vs 赛事）日期 |
| `waterloo-cemc-contests` | `app_deadline` | `"2027-02-24"` | `"2027-04-22"` | 不同竞赛（Pascal/Cayley/Fermat vs Euclid/Fryer）截止日 |
| `amazon-future-engineer` | `fee_type` | `"paid"` | `"free"` | 规则误把奖学金金额上下文当成收费 |
| `amazon-future-engineer` | `grades` | `[6,7,8,9,10]` | `[11,12]` | 子页 Career Tours（初中）vs 奖学金（高三） |
| `bankofamerica_student_program` | `app_deadline` | `"2026-12-14"` | `"2027-02-15"` | 规则匹配到 `app_open` 日期 |
| `bankofamerica_student_program` | `fee_type` | `"stipend"` | `"paid"` | LLM 把 `$18/hr` 错归为 `paid` |
| `microsoft-discovery-program` | `start` | `"2027-07-06"` | `"2026-07-06"` | 年份推断差异（2027 vs 2026） |
| `toshiba_exploravision` | `grades` | `[6]` | `[6,7,8,9,10,11,12]` | 规则只匹配单年级词 |
| `toshiba_exploravision` | `citizenship` | `["CA"]` | `["US","CA"]` | 规则仅抓到第一个国家 |
| `breakthrough-junior-challenge` | `app_deadline` | `"2027-09-15"` | `"2026-09-15"` | 年份推断差异 |
| `american_computer_science_league` | `app_deadline` | `"2026-10-19"` | `"2027-01-10"` | 赛季开赛日 vs Contest #1 截止日 |
| `bennington-young-writers-awards` | `fee_type` | `"paid"` | `"stipend"` | 奖金 `$2,000` 引发的误判 |
| `bennington-young-writers-awards` | `app_deadline` | `"2027-04-01"` | `"2026-11-01"` | 不同子页日期 |
| `carnegie_mellon_cs_scholars` | `start` | `"2027-06-26"` | `"2027-06-01"` | 精确开营日 vs 泛指 6 月 |
| `carnegie_mellon_cs_scholars` | `grades` | `[10]` | `[10,11]` | 申请时在读 10 年级 vs 升 11 年级 |
| `cosmos` | `grades` | `[8,9,10,11,12]` | `[9,10,11,12]` | "completing grades 8-12" |
| `broad-summer-scholars-program` | `citizenship` | `["US"]` | `["US","permanent resident","non-US citizen with employment authorization"]` | 表达粒度差异 |

---

## 4. 失败 URL 与原因

1. `perimeter-institute-issyp`（`https://perimeterinstitute.ca/issyp`）：**`HTTP 403`**（Cloudflare / WAF 拦截；Playwright headless 在当前站点同样受限）。
2. `bow-seat-ocean-awareness-contest`（`https://bowseat.org/programs/ocean-awareness-contest/`）：**`HTTP 404`**（子路径已改版失效，需核实新官网链接）。

---

## 5. LLM 实际花费

- 总 Token：**95,174 tokens**
- 实际总花费：**`$0.0050`**（远低于 `$0.50` 预算上限）

---

## 6. `data-gate` 前后对比

| Gate | 跑前（2026-11-27 基线） | 跑后（未 approve 状态） | 预计审核本批后可推进 |
| --- | --- | --- | --- |
| Gate 1（HS 推荐池同时具备已核实窗口 + 费用） | `0 / 269 (0.0%)` FAIL | `0 / 269 (0.0%)` FAIL | `approve --high` 可直接推进 4 条，加上 `medium` 可推进 12+ 条 |
| Gate 2（大厂名字墙） | `33 names; 0 empty; 0 at risk` PASS | `33 names; 0 empty; 0 at risk` PASS | 维持 PASS |
| Gate 3（加拿大 HS 覆盖 ≥ 20） | `3 (4 CA total)` FAIL | `3 (4 CA total)` FAIL | 待下一步在 `candidates.csv` 补 20+ 加拿大候选 |
| Gate 4（"在家免费" ≥ 10 且全核实） | `2 counted, 0 verified` FAIL | `2 counted, 0 verified` FAIL | `foyle-young-poets-award`、`bennington-young-writers-awards` 等已有免费引文 |

---

## 7. 建议优先审核的 10 条（`high` 置信度 / 直接推动 Gate 1）

1. `shad-canada`（5 `high`：含 `app_deadline`、`fee_type`、`total_weeks` 等，可直接 `npm run review -- approve shad-canada --high`）
2. `carnegie_mellon_cs_scholars`（5 `high`：含 `app_deadline`、`fee_type`、`total_weeks` 等，可直接 `approve --high`）
3. `cosmos`（5 `high`：含 `app_open`、`app_deadline`、`fee_type`、`total_weeks` 等，可直接 `approve --high`）
4. `first-canada-robotics`（2 `high`：直接覆盖 Gate 1 窗口与费用）
5. `broad-summer-scholars-program`（3 `high`：含 `app_deadline`、`total_weeks`，另 `fee_type` 在 `medium`）
6. `toshiba_exploravision`（1 `high` `app_deadline` + `medium` `fee_type`，Gate 1 高分项目 Score=20）
7. `bennington-young-writers-awards`（2 `high` + `medium` 免费与截止日，同时推进 Gate 1 与 Gate 4）
8. `bankofamerica_student_program`（2 `high` + 完整日期与津贴引文）
9. `amazon-future-engineer`（1 `high` + 完整奖学金与实习时间）
10. `shopify-dev-degree`（1 `high` + 12 `medium`，加拿大项目窗口与薪资齐全）
