# Break Planner v1 — 统筹计划（Orchestrator）

依据：`docs/PRD.md` v0.1。集成分支：`feat/break-planner`。三条工作流并行，各自在独立 worktree / 分支开发，统筹负责合并、跑全量测试、回写。

## 开放问题的默认假设（PRD §10，用户授权直接推进）

| # | 问题 | v1 假设 |
|---|---|---|
| 1 | "这个 skill" | `skills/extracurricular-schedule-planner/SKILL.md` |
| 2 | 数据库浏览是否免费 | 免费，降为二级视图 "Browse programs" |
| 3 | 冲突检查归属 | 免费版只给**日期重叠**提示；完整 H1–H5/S1–S8 留付费 |
| 4 | 大厂 logo | 只用文字名 |
| 5 | 学校识别覆盖 | 首批 = GTA + Waterloo 12 个安省教育局（项目文档 `gta-board-calendars-2026-27.md`）；学校名 → 局的匹配用关键词/别名表 + 局名直选 |
| 6 | 付费与账号 | v1 不登录；付费用 localStorage 里的 access token（对齐现有 `PAID_ACCESS_TOKENS`），无 token 只显示升级入口 |
| 7 | 中文界面受众 | 给家长；v1 先英文，i18n 字典结构先搭好，zh 字典随后补 |

## 工作流与分工

| WS | 子代理 | 分支 | 拥有的文件（只改这些） |
|---|---|---|---|
| A 日历引擎 + 校历数据 | agent-calendar | `ws/a-calendar` | `src/core/calendar.ts`, `src/core/holidays.ts`, `src/core/schools.ts`, `data/calendars/**`, `test/calendar.test.ts` |
| B 前端改版 | agent-frontend | `ws/b-frontend` | `public/index.html`, `public/styles.css`, `src/web/**`, `src/web/i18n/**` |
| C 推荐计划 + 数据门槛 | agent-recommend | `ws/c-recommend` | `src/core/recommend.ts`, `src/core/homepage.ts`, `scripts/data-gate.ts`, `data/reports/data-gate.md`, `test/recommend.test.ts`, MCP 注册（`src/mcp/server.ts` 只追加） |

共享文件（`package.json`、`src/core/schema.ts`、`README.md`、`STATUS.md`）：子代理不改，需要时在报告里提出，统筹合并。

## 接口契约（三方照此写，A/C 实现，B 调用）

```ts
// src/core/calendar.ts  (WS-A)
export type DayKind = "public_holiday" | "school_break" | "pa_day" | "long_weekend" | "user_block" | "deadline";
export type Certainty = "official" | "estimated" | "unverified";
export interface CalendarEvent {
  id: string; kind: DayKind; title: string;
  start: string; end: string;            // ISO YYYY-MM-DD, inclusive
  certainty: Certainty;                  // estimated → UI 显示 "Estimated — confirm with school"
  source?: string;                       // 官方 URL
}
export interface CalendarQuery {
  country: "US" | "CA"; region: string;  // 州/省两字母码, e.g. "ON", "CA", "NY"
  school?: string;                       // 自由输入
  panel?: "elementary" | "secondary";    // 默认 secondary（主用户 9–12 年级）
  from: string; to: string;              // 默认 today .. today+3 months
}
export interface CalendarResult {
  events: CalendarEvent[];
  board: { id: string; name: string } | null;   // 匹配到的教育局
  schoolMatch: "exact" | "board" | "none";
}
export function buildCalendar(q: CalendarQuery): CalendarResult;
export function detectLongWeekends(offDays: string[], from: string, to: string): CalendarEvent[]; // 确定性规则 ≥3 天连续非上课日
export function userBlocksToICS(blocks: UserBlock[]): string;
export interface UserBlock { id: string; title: string; start: string; end: string; hoursPerWeek?: number; }
export const REGIONS: { country: "US" | "CA"; code: string; name: string }[];

// src/core/schools.ts  (WS-A)
export function matchSchool(input: string, region: string): { boardId: string; boardName: string; confidence: "exact" | "board" } | null;

// src/core/recommend.ts  (WS-C)
export type AcademicGoal = "cs" | "math_science" | "medicine_health" | "business_econ" | "writing_journalism" | "arts" | "undecided";
export interface RecommendInput {
  grade: 9 | 10 | 11 | 12; goal: AcademicGoal; country: "US" | "CA"; region: string;
  environment?: "online" | "in_person" | "any"; window: { start: string; end: string };
  budget?: number; homeCity?: string;
}
export interface PlanEntry {
  activityId: string; name: string; start: string | null; end: string | null;
  hoursPerWeek: number | null; costStatus: "verified" | "unverified" | "free";
  appDeadline: string | null; deadlineCertainty: "verified" | "unverified";
}
export interface RecommendResult { plan: PlanEntry[]; conflicts: Conflict[]; notes: string[]; reminders: DeadlineEvent[]; }
export function recommendPlan(list: Activity[], input: RecommendInput): RecommendResult;
export function basicOverlaps(blocks: UserBlock[]): { a: string; b: string }[]; // 免费版

// src/core/homepage.ts  (WS-C)
export function bigCompanyWall(list: Activity[]): { name: string; count: number }[]; // PRD F7 过滤
export function freeAtHomeCount(list: Activity[]): { count: number; showOnHomepage: boolean };  // 数据不足 showOnHomepage=false
```

B 在 A/C 未合并前可先写本地 stub，合并时由统筹换成真实 import。

## 完成标准（每个 WS）
- `npm test` 全绿（含新增测试），`npm run typecheck` 通过，`npm run build:web` 能打包。
- 一个 commit 或少量 commit 在自己分支上，信息写清楚。
- 报告：做了什么、做了哪些假设、哪些 PRD 项未做/受数据限制。
