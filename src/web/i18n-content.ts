/**
 * zh rendering for English text produced by core (holiday/break titles, recommend notes,
 * conflict types). Core stays English-only (shared with MCP/API); localization lives in the web layer.
 * Unknown strings fall through unchanged — proper nouns (program/board names) stay as-is.
 */
import { getLang } from "./i18n.js";

const NAMES: Record<string, string> = {
  "New Year's Day": "元旦",
  "Martin Luther King Jr. Day": "马丁·路德·金纪念日",
  "Presidents' Day (Washington's Birthday)": "总统日",
  "Lincoln's Birthday": "林肯诞辰",
  "Memorial Day": "阵亡将士纪念日",
  Juneteenth: "六月节",
  "Independence Day": "美国独立日",
  "Labor Day": "劳动节",
  "Labour Day": "劳动节",
  "Columbus Day / Indigenous Peoples' Day": "哥伦布日 / 原住民日",
  "Veterans Day": "退伍军人节",
  Thanksgiving: "感恩节",
  "Day after Thanksgiving": "感恩节次日",
  "Christmas Eve": "平安夜",
  "Christmas Day": "圣诞节",
  "Day after Christmas": "圣诞节次日",
  "Boxing Day": "节礼日",
  "Good Friday": "耶稣受难日",
  "Easter Monday": "复活节星期一",
  "Victoria Day": "维多利亚日",
  "National Patriots' Day": "国家爱国者日",
  "Canada Day": "加拿大国庆日",
  "Civic Holiday": "公民假日",
  "British Columbia Day": "卑诗日",
  "Saskatchewan Day": "萨省日",
  "New Brunswick Day": "新不伦瑞克日",
  "Natal Day": "纳塔尔日",
  "Terry Fox Day": "泰瑞·福克斯日",
  "Heritage Day": "传统日",
  "Family Day": "家庭日",
  "Louis Riel Day": "路易·瑞尔日",
  "Islander Day": "岛民日",
  "National Day for Truth and Reconciliation": "全国真相与和解日",
  "National Indigenous Peoples Day": "全国原住民日",
  "Remembrance Day": "国殇纪念日",
  "Fête nationale du Québec": "魁北克国庆日",
  "Nunavut Day": "努纳武特日",
  "Discovery Day": "发现日",
  "Cesar Chavez Day": "塞萨尔·查维斯日",
  "Patriots' Day": "爱国者日",
  "Mardi Gras": "狂欢节",
  "Town Meeting Day": "镇民大会日",
  "Pioneer Day": "拓荒者日",
  "Nevada Day": "内华达日",
  "Alaska Day": "阿拉斯加日",
  "Seward's Day": "西沃德日",
  "Statehood Day": "建州纪念日",
  "Texas Independence Day": "得州独立日",
  "San Jacinto Day": "圣哈辛托日",
  "West Virginia Day": "西弗吉尼亚日",
  "King Kamehameha I Day": "卡美哈梅哈一世日",
  "Prince Jonah Kuhio Kalanianaole Day": "库希奥王子日",
  "Casimir Pulaski Day": "普瓦斯基日",
  "DC Emancipation Day": "华盛顿特区解放日",
  "Bennington Battle Day": "本宁顿战役纪念日",
  "Arbor Day": "植树节",
  "Board holiday": "教育局假日",
  "Winter break": "寒假",
  "March break": "三月假期",
  "Long weekend": "长周末",
  "PA day (no school)": "PA 日（不上课）",
  "PA days (no school)": "PA 日（不上课）",
  "Summer break (return date not yet published)": "暑假（返校日期未公布）",
};

const GOALS: Record<string, string> = {
  "Computer Science": "计算机",
  "Math & Science": "数学与理科",
  "Medicine & Health": "医学与健康",
  "Business & Economics": "商科与经济",
  "Writing & Journalism": "写作与新闻",
  Arts: "艺术",
  Undecided: "未定",
};

const FLAGS: Record<string, string> = {
  "program dates unverified": "项目日期未核实",
  "dates unknown (online; confirm it runs during this break)": "日期未知（线上项目，请确认假期内是否开放）",
  "cost unverified": "费用未核实",
  "deadline unverified": "截止日未核实",
};

const zh = () => getLang() === "zh";

/** Flags are "; "-joined but one flag itself contains "; ", so replace known phrases instead of splitting. */
function localizeFlags(flags: string): string {
  let out = flags;
  for (const [en, cn] of Object.entries(FLAGS)) out = out.split(en).join(cn);
  out = out.replace(/exploration direction: ([^;]+)/g, (_, d: string) => `探索方向：${GOALS[d.trim()] ?? d}`);
  return out.split("; ").join("；");
}

/** Localize a calendar event title from core (holiday / break / PA day). */
export function localizeTitle(title: string): string {
  if (!zh()) return title;
  if (NAMES[title]) return NAMES[title];
  let m = title.match(/^(.*) \(not a statutory holiday\)$/);
  if (m) return `${NAMES[m[1]] ?? m[1]}（非法定假日）`;
  m = title.match(/^(.*) \(no school\)$/);
  if (m) return `${NAMES[m[1]] ?? m[1]}（不上课）`;
  return title;
}

type Rule = [RegExp, (...g: string[]) => string];
const NOTE_RULES: Rule[] = [
  [/^Searched high-school programs for grade (\d+), (\w+) or global, goal (.+): (\d+) matched before date and status checks\.$/,
    (g, c, goal, n) => `已按 ${g} 年级、${c === "CA" ? "加拿大" : "美国"}及全球、方向「${GOALS[goal] ?? goal}」检索高中项目：日期和状态筛选前共 ${n} 个符合。`],
  [/^(\d+) paused program\(s\) excluded\.$/, (n) => `已排除 ${n} 个暂停的项目。`],
  [/^(\d+) program\(s\) excluded: their dates do not overlap (\S+) to (\S+)\.$/, (n, a, b) => `已排除 ${n} 个项目：时间与 ${a} 至 ${b} 不重叠。`],
  [/^(\d+) in-person or hybrid program\(s\) excluded: dates unknown, so we cannot place them in this break\.$/, (n) => `已排除 ${n} 个线下或混合项目：日期未知，无法排进这个假期。`],
  [/^(\d+) program\(s\) excluded: application deadline already passed \(look at next year's cycle\)\.$/, (n) => `已排除 ${n} 个项目：申请已截止（可关注下一年度）。`],
  [/^(\d+) selective, research, internship or scholarship program\(s\) left out: "Undecided" shows open, low-cost exploration only\.$/, (n) => `未列入 ${n} 个择优、科研、实习或奖学金类项目：方向「未定」只推荐开放、低成本的探索型项目。`],
  [/^Discontinued programs and programs not open to high school students are never recommended\.$/, () => "已停办或不面向高中生的项目不会被推荐。"],
  [/^Grade 12, September–December is application season \(S4\): keep new commitments light\.$/, () => "12 年级 9–12 月是大学申请季：尽量不新增重投入的活动。"],
  [/^(\d+) program\(s\) skipped: verified cost would exceed the budget of (.+)\.$/, (n, b) => `跳过 ${n} 个项目：已核实费用会超过预算 ${b}。`],
  [/^(\d+) program\(s\) skipped: would exceed the (\d+) h\/week (summer|school-term) cap\.$/, (n, h, s) => `跳过 ${n} 个项目：会超过${s === "summer" ? "暑假" : "学期中"}每周 ${h} 小时上限。`],
  [/^Hours per week unknown for (\d+) pick\(s\); the (\d+) h\/week cap was not checked for them\. Plan limited to (\d+) programs\.$/, (n, h, l) => `${n} 个推荐项目的每周时长未知，未检查每周 ${h} 小时上限；计划最多列 ${l} 个项目。`],
  [/^Cost unverified for (\d+) pick\(s\); the budget check covers verified costs only\.$/, (n) => `${n} 个推荐项目费用未核实；预算检查只计已核实的费用。`],
  [/^Budget compares numbers as given; USD and CAD are not converted\.$/, () => "预算按数字直接比较，美元和加元未换算。"],
  [/^No program fits all conditions yet\. Try another goal, format or break window; our database is still being verified\.$/, () => "暂时没有完全符合条件的项目。可以换个方向、形式或假期时间；数据库仍在核实中。"],
  [/^Canada coverage is limited; most suggestions are online programs open worldwide\.$/, () => "加拿大本地项目还在补充中，目前推荐以面向全球的线上项目为主。"],
  [/^(\d+) deadline\(s\) unverified: no reminders created for them\.$/, (n) => `${n} 个截止日未核实，未为其生成提醒。`],
  [/^(.+?): (.+)\.$/, (name, flags) => `${name}：${localizeFlags(flags)}。`],
];

/** Localize a recommendPlan note. */
export function localizeNote(note: string): string {
  if (!zh()) return note;
  for (const [re, fn] of NOTE_RULES) {
    const m = note.match(re);
    if (m) return fn(...m.slice(1));
  }
  return note;
}

const CONFLICT_ZH: Record<string, string> = {
  overlap: "日期重叠",
  overload: "每周时长超上限",
  travel: "出行缓冲不足",
  exam: "与考试周冲突",
  deadline_passed: "申请已截止",
  missing_data: "信息不全，无法检查",
  commute: "通勤过长",
  parent_time: "家长接送时间超上限",
};

/** Localize a planner Conflict for display. */
export function localizeConflict(c: { type: string; items: string[]; detail: string }): string {
  if (!zh()) return c.detail;
  return `${CONFLICT_ZH[c.type] ?? c.type}：${c.items.join("、")}`;
}
