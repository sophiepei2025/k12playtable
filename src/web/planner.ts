/**
 * Break Planner primary view: hero form → calendar (month grid + agenda list),
 * user blocks (localStorage), .ics export, paid recommendation strip,
 * big-company wall. Calendar / recommend / homepage logic comes ONLY from ./core-api.js.
 */
import type { Activity } from "../core/schema.js";
import { addDays } from "../core/planner.js";
import {
  REGIONS,
  basicOverlaps,
  bigCompanyWall,
  buildCalendar,
  freeAtHomeCount,
  userBlocksToICS,
  type AcademicGoal,
  type CalendarEvent,
  type CalendarQuery,
  type CalendarResult,
  type DayKind,
  type RecommendResult,
  type UserBlock,
} from "./core-api.js";
import { locale, regionName, t, type Key } from "./i18n.js";
import { localizeConflict, localizeNote, localizeTitle } from "./i18n-content.js";
import { $, closeModal, download, esc, openModal, toast } from "./ui.js";

const BLOCKS_KEY = "bp_blocks_v1";
const QUERY_KEY = "bp_query_v1";
const TOKEN_KEY = "bp_access_token";
const KINDS: DayKind[] = ["public_holiday", "long_weekend", "school_break", "pa_day", "user_block", "deadline"];

interface HeroState {
  country: "US" | "CA";
  region: string;
  school: string;
  goal: AcademicGoal;
  from: string;
  to: string;
}

interface DayItem {
  kind: DayKind;
  title: string;
  certainty: CalendarEvent["certainty"];
  start: string;
  blockId?: string;
}

let getAll: () => Activity[] = () => [];
let hero: HeroState | null = null;
let cal: CalendarResult | null = null;
let plan: RecommendResult | null = null;
let blocks: UserBlock[] = loadJSON<UserBlock[]>(BLOCKS_KEY, []);

// ---------- storage ----------
function loadJSON<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function saveJSON(key: string, v: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
}
function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
function setToken(v: string | null) {
  try {
    if (v) localStorage.setItem(TOKEN_KEY, v);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode */
  }
}
function persistBlocks() {
  if (!saveJSON(BLOCKS_KEY, blocks)) toast(t("toast.storage"));
}

// ---------- dates ----------
const pad = (n: number) => String(n).padStart(2, "0");
const isoLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoLocal(new Date());
function plusMonths(iso: string, n: number) {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const fmtDay = (iso: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  new Intl.DateTimeFormat(locale(), { ...opts, timeZone: "UTC" }).format(utc(iso));
const fmtRange = (s: string, e: string) => (s === e ? fmtDay(s, { weekday: "short", month: "short", day: "numeric" }) : `${fmtDay(s)} – ${fmtDay(e)}`);

// ---------- hero ----------
function regionLabel(country: string, code: string) {
  const r = REGIONS.find((x) => x.country === country && x.code === code);
  return r ? regionName(r.country, r.code, r.name) : code;
}

function fillRegions(country: "US" | "CA", selected?: string) {
  const sel = $("hRegion") as HTMLSelectElement;
  const list = REGIONS.filter((r) => r.country === country);
  sel.innerHTML = list.map((r) => `<option value="${esc(r.code)}">${esc(regionName(r.country, r.code, r.name))}</option>`).join("");
  const pick = selected && list.some((r) => r.code === selected) ? selected : country === "CA" ? "ON" : list[0]?.code;
  if (pick) sel.value = pick;
}

function readHero(): HeroState {
  const v = (id: string) => ($(id) as HTMLInputElement).value;
  return {
    country: v("hCountry") === "US" ? "US" : "CA",
    region: v("hRegion"),
    school: v("hSchool").trim(),
    goal: v("hGoal") as AcademicGoal,
    from: v("hFrom"),
    to: v("hTo"),
  };
}

function writeHero(h: HeroState) {
  ($("hCountry") as HTMLSelectElement).value = h.country;
  fillRegions(h.country, h.region);
  ($("hSchool") as HTMLInputElement).value = h.school;
  ($("hGoal") as HTMLSelectElement).value = h.goal;
  ($("hFrom") as HTMLInputElement).value = h.from;
  ($("hTo") as HTMLInputElement).value = h.to;
}

function showCalendar(h: HeroState) {
  if (!h.from || !h.to) return;
  if (h.to < h.from) [h.from, h.to] = [h.to, h.from];
  hero = h;
  saveJSON(QUERY_KEY, h);
  const q: CalendarQuery = { country: h.country, region: h.region, from: h.from, to: h.to, panel: "secondary" };
  if (h.school) q.school = h.school;
  cal = buildCalendar(q);
  plan = null;
  $("paidPanel").hidden = true;
  $("calPrompt").hidden = true;
  $("calBody").hidden = false;
  renderCalendar();
}

// ---------- calendar render ----------
function itemsByDay(): Map<string, DayItem[]> {
  const map = new Map<string, DayItem[]>();
  const put = (start: string, end: string, item: DayItem) => {
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const arr = map.get(d) ?? [];
      arr.push(item);
      map.set(d, arr);
    }
  };
  for (const e of cal?.events ?? []) put(e.start, e.end, { kind: e.kind, title: evTitle(e), certainty: e.certainty, start: e.start });
  for (const b of blocks) put(b.start, b.end, { kind: "user_block", title: b.title, certainty: "official", start: b.start, blockId: b.id });
  for (const r of plan?.reminders ?? [])
    if (r.type === "app_deadline") put(r.date, r.date, { kind: "deadline", title: r.name, certainty: "unverified", start: r.date });
  for (const arr of map.values()) arr.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  return map;
}

/** Engine titles (holidays, breaks, PA days) are localized in the web layer; user blocks and program names stay as typed. */
const evTitle = (e: CalendarEvent) => (e.kind === "long_weekend" ? t("kind.long_weekend") : e.kind === "user_block" ? e.title : localizeTitle(e.title));

function certLabel(c: CalendarEvent["certainty"]) {
  return c === "estimated" ? t("cert.estimated") : c === "unverified" ? t("cert.unverified") : "";
}

/** Multi-day items print their title only where a run starts (or a week / month starts); other days get a bar. */
function chip(it: DayItem, iso: string, weekday: number) {
  const tip = [it.title, t(`kind.${it.kind}` as Key), certLabel(it.certainty)].filter(Boolean).join(" · ");
  const head = iso === it.start || weekday === 0 || iso.endsWith("-01");
  const cls = `tag k-${it.kind} c-${it.certainty}${head ? "" : " cont"}`;
  const text = head ? esc(it.title) : "&nbsp;";
  return it.blockId
    ? `<button type="button" class="${cls}" data-edit="${esc(it.blockId)}" title="${esc(tip)}" aria-label="${esc(t("cal.editAria", { name: it.title }))}">${text}</button>`
    : `<span class="${cls}" title="${esc(tip)}"${head ? "" : ' aria-hidden="true"'}>${text}</span>`;
}

function monthGrid(year: number, month: number, byDay: Map<string, DayItem[]>, from: string, to: string) {
  const first = new Date(Date.UTC(year, month, 1));
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const lead = first.getUTCDay(); // Sunday-first, as on North American school calendars
  const today = todayISO();
  const dowFmt = new Intl.DateTimeFormat(locale(), { weekday: locale() === "zh-CN" ? "narrow" : "short", timeZone: "UTC" });
  const dows = Array.from({ length: 7 }, (_, i) => `<div class="dow" aria-hidden="true">${esc(dowFmt.format(new Date(Date.UTC(2023, 0, 1 + i))))}</div>`).join("");
  let cells = "";
  for (let i = 0; i < lead; i++) cells += `<div class="day out" aria-hidden="true"></div>`;
  for (let d = 1; d <= days; d++) {
    const iso = `${year}-${pad(month + 1)}-${pad(d)}`;
    const wd = (lead + d - 1) % 7;
    const items = byDay.get(iso) ?? [];
    const inWin = iso >= from && iso <= to;
    const shown = items.slice(0, 3).map((it) => chip(it, iso, wd)).join("");
    const more = items.length > 3 ? `<span class="more-n">${esc(t("cal.more", { n: items.length - 3 }))}</span>` : "";
    const label = fmtDay(iso, { weekday: "long", month: "long", day: "numeric" });
    cells += `<div class="day in${wd === 0 || wd === 6 ? " weekend" : ""}${iso === today ? " today" : ""}${inWin ? "" : " dim"}">
      <span class="day-num">${d}</span>
      <button type="button" class="cal-add" data-date="${iso}" aria-label="${esc(t("cal.addAria", { date: label }))}">${esc(t("cal.add"))}</button>
      ${shown}${more}
    </div>`;
  }
  const title = new Intl.DateTimeFormat(locale(), { year: "numeric", month: "long", timeZone: "UTC" }).format(first);
  return `<section class="month" aria-label="${esc(title)}"><h3>${esc(title)}</h3><div class="month-grid">${dows}${cells}</div></section>`;
}

interface AgendaRow {
  start: string;
  end: string;
  kind: DayKind;
  title: string;
  certainty: CalendarEvent["certainty"];
  block?: UserBlock;
}

function renderAgenda(from: string, to: string) {
  const rows: AgendaRow[] = [
    ...(cal?.events ?? []).map((e) => ({ start: e.start, end: e.end, kind: e.kind, title: evTitle(e), certainty: e.certainty })),
    ...blocks.filter((b) => b.start <= to && b.end >= from).map((b) => ({ start: b.start, end: b.end, kind: "user_block" as const, title: b.title, certainty: "official" as const, block: b })),
    ...(plan?.reminders ?? [])
      .filter((r) => r.type === "app_deadline" && r.date >= from && r.date <= to)
      .map((r) => ({ start: r.date, end: r.date, kind: "deadline" as const, title: r.name, certainty: "unverified" as const })),
  ].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)));
  if (!rows.length) return `<li>${esc(t("cal.empty"))}</li>`;
  const monthFmt = new Intl.DateTimeFormat(locale(), { year: "numeric", month: "long", timeZone: "UTC" });
  let lastMonth = "";
  return rows
    .map((r) => {
      const m = r.start.slice(0, 7);
      const head = m !== lastMonth ? `<li class="agenda-month">${esc(monthFmt.format(utc(`${m}-01`)))}</li>` : "";
      lastMonth = m;
      const cert = certLabel(r.certainty);
      const hours = r.block?.hoursPerWeek ? ` · ${esc(t("hours.n", { n: r.block.hoursPerWeek }))}` : "";
      const acts = r.block
        ? `<span class="agenda-acts">
            <button type="button" class="btn-mini" data-edit="${esc(r.block.id)}" aria-label="${esc(t("cal.editAria", { name: r.title }))}">${esc(t("cal.edit"))}</button>
            <button type="button" class="btn-mini" data-del="${esc(r.block.id)}" aria-label="${esc(t("cal.deleteAria", { name: r.title }))}">${esc(t("cal.delete"))}</button>
          </span>`
        : "";
      return `${head}<li>
        <span class="agenda-date">${esc(fmtRange(r.start, r.end))}</span>
        <span class="tag k-${r.kind} c-${r.certainty}">${esc(t(`kind.${r.kind}` as Key))}</span>
        <span class="agenda-title">${esc(r.title)}${hours}</span>
        ${cert ? `<span class="cert ${r.certainty}">${esc(cert)}</span>` : ""}
        ${acts}
      </li>`;
    })
    .join("");
}

function renderBoard() {
  if (!hero || !cal) return "";
  const region = regionLabel(hero.country, hero.region);
  if (cal.board) return esc(t("cal.board", { name: "\u0000" })).replace("\u0000", `<strong>${esc(cal.board.name)}</strong>`);
  return esc(t(hero.school ? "cal.noBoard" : "cal.noSchool", { region }));
}

function renderOverlaps() {
  const pairs = basicOverlaps(blocks);
  const box = $("overlapWarn");
  if (!pairs.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const name = (id: string) => blocks.find((b) => b.id === id)?.title ?? id;
  box.innerHTML = `<ul>${pairs.map((p) => `<li>${esc(t("cal.overlap", { a: name(p.a), b: name(p.b) }))}</li>`).join("")}</ul>`;
  box.hidden = false;
}

/** PRD §6 gate 3: Canada has < 20 high-school records, so recommendations are flagged "coming soon". */
const CANADA_READY = false;

export function renderCalendar() {
  $("caSoon").hidden = !(hero && hero.country === "CA" && !CANADA_READY);
  if (!hero || !cal) return;
  const { from, to } = hero;
  $("calBoard").innerHTML = renderBoard();
  $("calLegend").innerHTML = KINDS.map((k) => `<li><span class="tag k-${k}">${esc(t(`kind.${k}` as Key))}</span></li>`).join("");
  const byDay = itemsByDay();
  const months: string[] = [];
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)) - 1;
  const endKey = to.slice(0, 7);
  for (let i = 0; i < 6; i++) {
    months.push(monthGrid(y, m, byDay, from, to));
    if (`${y}-${pad(m + 1)}` >= endKey) break;
    m++;
    if (m > 11) (m = 0), y++;
  }
  $("calMonths").innerHTML = months.join("");
  $("agendaList").innerHTML = renderAgenda(from, to);
  ($("icsExportBtn") as HTMLButtonElement).disabled = blocks.length === 0;
  renderOverlaps();
}

// ---------- user blocks ----------
function openBlockModal(opts: { date?: string; block?: UserBlock }) {
  const b = opts.block;
  const start = b?.start ?? opts.date ?? hero?.from ?? todayISO();
  const end = b?.end ?? start;
  openModal(
    t(b ? "block.editTitle" : "block.addTitle"),
    `<form id="blockForm" class="form-grid" novalidate>
      <div class="form-group full"><label for="bTitle">${esc(t("block.name"))}</label><input id="bTitle" required maxlength="120" value="${esc(b?.title ?? "")}" /></div>
      <div class="form-group"><label for="bStart">${esc(t("block.start"))}</label><input id="bStart" type="date" required value="${esc(start)}" /></div>
      <div class="form-group"><label for="bEnd">${esc(t("block.end"))}</label><input id="bEnd" type="date" required value="${esc(end)}" /></div>
      <div class="form-group"><label for="bHours">${esc(t("block.hours"))}</label><input id="bHours" type="number" min="0" max="80" step="0.5" inputmode="decimal" value="${esc(b?.hoursPerWeek ?? "")}" /></div>
      <div class="form-group full form-error" id="bError" role="alert" aria-live="assertive"></div>
      <div class="form-group full plan-actions">
        <span>${b ? `<button type="button" class="btn btn-danger-outline" id="bDelete">${esc(t("cal.delete"))}</button>` : ""}</span>
        <span style="display:flex;gap:8px">
          <button type="button" class="btn" id="bCancel">${esc(t("block.cancel"))}</button>
          <button type="submit" class="btn btn-primary">${esc(t("block.save"))}</button>
        </span>
      </div>
    </form>`,
  );
  $("bCancel").addEventListener("click", closeModal);
  $("bDelete")?.addEventListener("click", () => b && deleteBlock(b.id));
  $("blockForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const val = (id: string) => ($(id) as HTMLInputElement).value.trim();
    const title = val("bTitle"), s = val("bStart"), en = val("bEnd"), h = val("bHours");
    const err = $("bError");
    if (!title) return (err.textContent = t("block.errName")), $("bTitle").focus();
    if (!s || !en || en < s) return (err.textContent = t("block.errEnd")), $("bEnd").focus();
    const next: UserBlock = { id: b?.id ?? `ub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, title, start: s, end: en };
    if (h && Number(h) > 0) next.hoursPerWeek = Number(h);
    blocks = b ? blocks.map((x) => (x.id === b.id ? next : x)) : [...blocks, next];
    persistBlocks();
    closeModal();
    renderCalendar();
    toast(t("toast.saved"));
  });
}

function deleteBlock(id: string) {
  blocks = blocks.filter((b) => b.id !== id);
  persistBlocks();
  closeModal();
  renderCalendar();
  toast(t("toast.deleted"));
}

function exportICS() {
  if (!blocks.length) return toast(t("toast.noBlocks"));
  download("my-break-plan.ics", userBlocksToICS(blocks));
}

// ---------- paid strip ----------
function renderUpgrade() {
  const p = $("paidPanel");
  p.innerHTML = `<h3>${esc(t("paid.upTitle"))}</h3>
    <p>${esc(t("paid.upBody"))}</p>
    <button type="button" class="btn btn-primary" id="upgradeBtn">${esc(t("paid.upCta"))}</button>
    <form class="token-row" id="tokenForm">
      <label for="tokenInput" class="inline-label">${esc(t("paid.token"))}</label>
      <input id="tokenInput" type="password" autocomplete="off" />
      <button type="submit" class="btn">${esc(t("paid.unlock"))}</button>
    </form>`;
  p.hidden = false;
  $("upgradeBtn").addEventListener("click", () => toast(t("paid.soon")));
  $("tokenForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = ($("tokenInput") as HTMLInputElement).value.trim();
    if (!v) return toast(t("paid.tokenEmpty"));
    setToken(v);
    runPlan();
  });
}

function costCell(c: "verified" | "unverified" | "free") {
  return c === "free" ? `<span class="tag k-long_weekend">${esc(t("cost.free"))}</span>` : c === "verified" ? `<span class="tag env">${esc(t("cost.verified"))}</span>` : `<span class="cert unverified">${esc(t("cert.unverified"))}</span>`;
}
const unv = () => `<span class="cert unverified">${esc(t("cert.unverified"))}</span>`;

function renderPlan() {
  if (!plan || !hero) return;
  const p = $("paidPanel");
  const byId = new Map(getAll().map((a) => [a.id, a]));
  const rows = plan.plan
    .map((e) => {
      const a = byId.get(e.activityId);
      const name = a ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(e.name)}</a>` : esc(e.name);
      const when = e.start ? esc(fmtRange(e.start, e.end ?? e.start)) : unv();
      const hours = e.hoursPerWeek !== null ? esc(t("hours.n", { n: e.hoursPerWeek })) : unv();
      const dl = e.appDeadline ? `${esc(fmtDay(e.appDeadline, { year: "numeric", month: "short", day: "numeric" }))}${e.deadlineCertainty === "unverified" ? ` ${unv()}` : ""}` : unv();
      return `<tr><td>${name}</td><td data-label="${esc(t("paid.when"))}">${when}</td><td data-label="${esc(t("paid.hours"))}">${hours}</td><td data-label="${esc(t("paid.cost"))}">${costCell(e.costStatus)}</td><td data-label="${esc(t("paid.deadline"))}">${dl}</td></tr>`;
    })
    .join("");
  const conflicts = plan.conflicts.length ? `<h3>${esc(t("paid.clashes"))}</h3><ul>${[...new Set(plan.conflicts.map((c) => localizeConflict({ ...c, items: c.items.map((id) => plan!.plan.find((p) => p.activityId === id)?.name ?? id) })))].map((line) => `<li>${esc(line)}</li>`).join("")}</ul>` : "";
  const rem = plan.reminders.slice(0, 6);
  const reminders = rem.length
    ? `<h3>${esc(t("paid.reminders"))}</h3><ul>${rem.map((r) => `<li>${esc(fmtDay(r.date, { year: "numeric", month: "short", day: "numeric" }))} — ${esc(r.name)}: ${esc(t(`rem.${r.type}` as Key))}</li>`).join("")}</ul>`
    : "";
  const notes = plan.notes.length ? `<p>${plan.notes.map((n) => esc(localizeNote(n))).join("<br>")}</p>` : "";
  p.innerHTML = `<h3>${esc(t("paid.title", { from: fmtDay(hero.from), to: fmtDay(hero.to) }))}</h3>
    ${plan.plan.length ? `<table class="plan-table"><thead><tr><th></th><th>${esc(t("paid.when"))}</th><th>${esc(t("paid.hours"))}</th><th>${esc(t("paid.cost"))}</th><th>${esc(t("paid.deadline"))}</th></tr></thead><tbody>${rows}</tbody></table>` : `<p>${esc(t("paid.none"))}</p>`}
    ${notes}${conflicts}${reminders}
    <div class="plan-actions">
      <button type="button" class="btn btn-primary" id="addAllBtn" ${plan.plan.length ? "" : "disabled"}>${esc(t("paid.addAll"))}</button>
      <button type="button" class="linklike" id="signoutBtn">${esc(t("paid.signout"))}</button>
    </div>`;
  p.hidden = false;
  $("addAllBtn").addEventListener("click", addAll);
  $("signoutBtn").addEventListener("click", () => {
    setToken(null);
    plan = null;
    $("paidPanel").hidden = true;
    renderCalendar();
  });
}

let planReq = 0;
async function runPlan() {
  if (!hero) return;
  const token = getToken();
  if (!token) {
    plan = null;
    renderUpgrade();
    renderCalendar();
    return;
  }
  const grade = Number(($("pGrade") as HTMLSelectElement).value) as 9 | 10 | 11 | 12;
  const body = { grade, goal: hero.goal, country: hero.country, region: hero.region, environment: "any", window: { start: hero.from, end: hero.to } };
  const reqId = ++planReq;
  try {
    // Plans are computed and gated server-side (PAID_ACCESS_TOKENS); the browser never runs recommendPlan.
    const r = await fetch("/api/recommend", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    if (reqId !== planReq) return;
    if (r.status === 401) {
      setToken(null);
      plan = null;
      renderUpgrade();
      renderCalendar();
      toast(t("paid.invalid"));
      return;
    }
    if (!r.ok) throw new Error(String(r.status));
    plan = (await r.json()) as RecommendResult;
  } catch {
    if (reqId !== planReq) return;
    toast(t("paid.error"));
    return;
  }
  renderPlan();
  renderCalendar();
}

function addAll() {
  if (!plan) return;
  let added = 0, skipped = 0;
  for (const e of plan.plan) {
    if (!e.start || !e.end) {
      skipped++;
      continue;
    }
    const id = `rec-${e.activityId}`;
    if (blocks.some((b) => b.id === id)) continue;
    const b: UserBlock = { id, title: e.name, start: e.start, end: e.end };
    if (e.hoursPerWeek !== null) b.hoursPerWeek = e.hoursPerWeek;
    blocks.push(b);
    added++;
  }
  persistBlocks();
  renderCalendar();
  toast([t("paid.added", { n: added }), skipped ? t("paid.skipped", { n: skipped }) : ""].filter(Boolean).join(" "));
}

// ---------- homepage wall ----------
export function renderWall() {
  const all = getAll();
  const names = bigCompanyWall(all).slice(0, 14);
  $("wallNames").innerHTML = names.map((n) => `<span class="wall-name">${esc(n.name)}</span>`).join("");
  const free = freeAtHomeCount(all);
  $("wallFree").hidden = !free.showOnHomepage;
  $("wallFree").textContent = free.showOnHomepage ? t("wall.free", { n: free.count }) : "";
  $("wall").hidden = names.length === 0 && !free.showOnHomepage;
}

/** Re-render everything language-dependent. */
export function rerenderPlanner() {
  const selRegion = ($("hRegion") as HTMLSelectElement).value;
  fillRegions(($("hCountry") as HTMLSelectElement).value === "US" ? "US" : "CA", selRegion);
  for (const o of ($("pGrade") as HTMLSelectElement).options) o.textContent = t("grade.n", { n: o.value });
  renderWall();
  renderCalendar();
  if (!$("paidPanel").hidden) {
    if (plan) renderPlan();
    else renderUpgrade();
  }
}

// ---------- init ----------
export function initPlanner(all: () => Activity[]) {
  getAll = all;
  const saved = loadJSON<HeroState | null>(QUERY_KEY, null);
  const today = todayISO();
  const defaults: HeroState = { country: "CA", region: "ON", school: "", goal: "undecided", from: today, to: plusMonths(today, 3) };
  // A saved query whose window already ended falls back to the default window.
  const start = saved && saved.to >= today ? saved : saved ? { ...saved, from: defaults.from, to: defaults.to } : defaults;
  writeHero(start);

  $("hCountry").addEventListener("change", () => fillRegions(($("hCountry") as HTMLSelectElement).value === "US" ? "US" : "CA"));
  $("heroForm").addEventListener("submit", (e) => {
    e.preventDefault();
    showCalendar(readHero());
    $("calendarSection").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("paidBtn").addEventListener("click", runPlan);
  $("addBlockBtn").addEventListener("click", () => openBlockModal({}));
  $("icsExportBtn").addEventListener("click", exportICS);
  $("calendarSection").addEventListener("click", (e) => {
    const el = e.target as HTMLElement;
    const add = el.closest<HTMLElement>("[data-date]");
    if (add) return openBlockModal({ date: add.dataset.date! });
    const edit = el.closest<HTMLElement>("[data-edit]");
    if (edit) {
      const b = blocks.find((x) => x.id === edit.dataset.edit);
      if (b) openBlockModal({ block: b });
      return;
    }
    const del = el.closest<HTMLElement>("[data-del]");
    if (del) deleteBlock(del.dataset.del!);
  });
  for (const o of ($("pGrade") as HTMLSelectElement).options) o.textContent = t("grade.n", { n: o.value });
  // Calendar shows without signup: render the saved (or default) query straight away.
  if (saved) showCalendar(readHero());
}
