/**
 * Browser entry. Uses the exact same core code as the MCP server and API
 * (search, signals, compare, deadlines), bundled by esbuild into public/app.js.
 *
 * Views: "My calendar" (primary, ./planner.ts) and "Browse programs" (secondary, below).
 */
import type { Activity } from "../core/schema.js";
import { compare, getById, search, type SearchFilters } from "../core/search.js";
import { explainSignals, formatCost, tierOf } from "../core/signals.js";
import { getDeadlines, toICS, type PlanItem } from "../core/planner.js";
import { buildIssueReport } from "../core/issue.js";
import { activityLogistics, CITY_COORDS, type FamilyLogistics } from "../core/logistics.js";
import { applyStatic, getLang, setLang, t, tr, type Key } from "./i18n.js";
import { $, closeModal, download, esc, openModal, toast, wireModal } from "./ui.js";
import { initPlanner, renderWall, rerenderPlanner } from "./planner.js";

let ALL: Activity[] = [];
let loaded = false;
const SAVED_KEY = "ecf_saved_v1";
const meta = (n: string) => document.querySelector<HTMLMetaElement>(`meta[name="${n}"]`)?.content || undefined;

// ---------- storage (safe) ----------
function loadSaved(): string[] {
  try {
    return JSON.parse(localStorage.getItem(SAVED_KEY) || "[]");
  } catch {
    return [];
  }
}
let saved = new Set<string>(loadSaved());
const compareSet = new Set<string>();
const openWhy = new Set<string>();
function persist() {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify([...saved]));
  } catch {
    /* private mode */
  }
  $("savedCount").textContent = String(saved.size);
}

// ---------- filters <-> UI ----------
function readFilters(): SearchFilters {
  const v = (id: string) => ($(id) as HTMLInputElement).value;
  const f: SearchFilters = { limit: 60 };
  if (v("q").trim()) f.q = v("q").trim();
  if (v("audience")) f.audience = [v("audience") as "high_school"];
  if (v("grade")) f.grade = Number(v("grade"));
  if (v("subject")) f.subjects = [v("subject")];
  if (v("category")) f.category = [v("category")];
  if (v("environment")) f.environment = [v("environment") as "online"];
  if (v("organizer")) f.organizer_type = [v("organizer") as "company"];
  if (v("country")) f.country = [v("country") as "CA"];
  if (v("sort")) f.sort = v("sort") as "deadline";
  if (v("home")) f.home_city = v("home");
  if (($("verified") as HTMLInputElement).checked) f.verified_only = true;
  return f;
}

function applyFiltersToUI(f: SearchFilters) {
  const set = (id: string, val: unknown) => (($(id) as HTMLInputElement).value = val === undefined ? "" : String(val));
  set("q", f.q);
  set("audience", f.audience?.[0] ?? "high_school");
  set("grade", f.grade);
  const subj = f.subjects?.[0];
  const opts = [...($("subject") as HTMLSelectElement).options].map((o) => o.value);
  set("subject", subj && opts.includes(subj) ? subj : "");
  set("category", f.category?.[0]);
  set("environment", f.environment?.[0]);
  set("organizer", f.organizer_type?.[0] ?? (f.big_company ? "company" : undefined));
  set("country", f.country?.[0]);
}

// ---------- render ----------
function fact(label: string, value: string | null) {
  return value
    ? `<div class="fact"><b>${esc(label)}</b>${esc(value)}</div>`
    : `<div class="fact unknown"><b>${esc(label)}</b>${esc(t("cert.unverified"))}</div>`;
}

function whyHtml(a: Activity) {
  const s = explainSignals(a);
  return `<div>${esc(s.organizer_note)}</div>${s.caveats.length ? `<ul>${s.caveats.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}`;
}

const family = (): FamilyLogistics => ({ home_city: ($("home") as HTMLSelectElement).value || undefined });

function card(a: Activity) {
  const tier = tierOf(a);
  const lg = activityLogistics(a, family());
  const isSaved = saved.has(a.id);
  const inCmp = compareSet.has(a.id);
  const hours = a.hours_per_week !== null ? t("hours.n", { n: a.hours_per_week }) : null;
  return `<div class="card" data-id="${esc(a.id)}">
    <div>
      <div class="tags" style="margin:0 0 8px">
        <span class="tier ${tier}">${esc(tr("tier.", tier))}</span>
        <span class="tag">${esc(tr("org.", a.organizer.type))}</span>
        ${a.environment ? `<span class="tag env">${esc(tr("env.", a.environment))}</span>` : ""}
        ${a.region.country === "CA" ? `<span class="tag">${esc(t("tag.canada"))}</span>` : ""}
        ${a.status === "discontinued" ? `<span class="tag status-ended">${esc(t("tag.discontinued"))}</span>` : ""}
        ${!a.audience.includes("high_school") ? `<span class="tag time">${esc(t("tag.uniOnly"))}</span>` : ""}
      </div>
      <h3 class="card-title">${esc(a.name)}</h3>
      <p class="card-desc">${esc(a.description)}</p>
      <div class="facts">
        ${fact(t("fact.cost"), formatCost(a))}
        ${fact(t("fact.deadline"), a.dates.app_deadline)}
        ${fact(t("fact.time"), hours)}
        ${fact(t("fact.selectivity"), a.selectivity ? tr("sel.", a.selectivity) : null)}
      </div>
      <div class="why ${openWhy.has(a.id) ? "open" : ""}" id="why-${esc(a.id)}">${openWhy.has(a.id) ? whyHtml(a) : ""}</div>
    </div>
    <div>
      <div class="card-meta">
        <div><strong>${esc(t("card.gettingThere"))}</strong> ${esc(lg.est_commute_minutes && lg.est_commute_minutes > 0 ? t("card.commute", { n: lg.est_commute_minutes }) : tr("band.", lg.band))}</div>
        ${a.timing_text ? `<div><strong>${esc(t("card.when"))}</strong> ${esc(a.timing_text)}</div>` : ""}
        ${a.window_text && !a.dates.app_deadline ? `<div><strong>${esc(t("card.applications"))}</strong> ${esc(a.window_text)}</div>` : ""}
        <div><strong>${esc(t("card.grades"))}</strong> ${esc(a.grades.length ? a.grades.join(", ") : a.audience.map((x) => tr("f.aud.", x)).join(", "))}</div>
        <div><strong>${esc(t("card.lastVerified"))}</strong> ${esc(a.last_verified ?? t("card.notYet"))}</div>
      </div>
      <div class="card-actions">
        <a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(t("card.site"))}</a>
        <span>
          <button type="button" class="btn-mini" data-act="why" aria-expanded="${openWhy.has(a.id)}">${esc(t("card.why"))}</button>
          <button type="button" class="btn-mini ${isSaved ? "on" : ""}" data-act="save" aria-pressed="${isSaved}">${esc(t(isSaved ? "card.saved" : "card.save"))}</button>
          <button type="button" class="btn-mini ${inCmp ? "on" : ""}" data-act="cmp" aria-pressed="${inCmp}">${esc(t("card.compare"))}</button>
          <button type="button" class="btn-mini" data-act="report">${esc(t("card.report"))}</button>
        </span>
      </div>
    </div>
  </div>`;
}

function render() {
  if (!loaded) return;
  const f = readFilters();
  const res = search(ALL, f);
  $("resultStats").textContent = t("stats.count", { n: res.total, total: ALL.length });
  const byId = new Map(ALL.map((a) => [a.id, a]));
  $("cardsGrid").innerHTML =
    res.results.map((s) => card(byId.get(s.id)!)).join("") +
    (res.total > res.results.length
      ? `<div style="grid-column:1/-1;text-align:center;padding:16px;color:var(--muted);font-size:13px">${esc(t("stats.first", { n: res.results.length }))}</div>`
      : "");
  updateTray();
}

function updateTray() {
  const n = compareSet.size;
  $("tray").classList.toggle("show", n > 0);
  $("trayText").textContent = t("tray.text", { n });
}

// ---------- modals ----------

function showCompare() {
  const c = compare(ALL, [...compareSet]);
  const head = `<tr><th></th>${c.activities.map((a) => `<th><a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(a.name)}</a></th>`).join("")}</tr>`;
  const rows = c.rows
    .map(
      (r) =>
        `<tr><th>${esc(tr("cmp.", r.label))}</th>${r.values
          .map((v) => `<td class="${v === "unknown" ? "unknown" : ""}">${esc(v === "unknown" ? t("cert.unverified") : Array.isArray(v) ? v.join(", ") : v === true ? t("yes") : v === false ? t("no") : String(v).replace(/_/g, " "))}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  openModal(t("cmp.title"), `<table class="cmp">${head}${rows}</table>`);
}

function showSaved() {
  const items = [...saved].map((id) => getById(ALL, id)).filter((a): a is Activity => !!a);
  if (!items.length) return openModal(t("saved.title"), `<p>${esc(t("saved.empty"))}</p>`);
  const plan: PlanItem[] = items.map((a) => ({
    id: a.id,
    name: a.name,
    start: a.dates.start,
    end: a.dates.end,
    hours_per_week: a.hours_per_week,
    app_open: a.dates.app_open,
    app_deadline: a.dates.app_deadline,
    decision: a.dates.decision,
  }));
  const events = getDeadlines(plan);
  const list = items
    .map((a) => `<li><a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(a.name)}</a> — ${esc(t("saved.deadline", { d: a.dates.app_deadline ?? t("cert.unverified") }))}</li>`)
    .join("");
  openModal(
    t("saved.title"),
    `<ul>${list}</ul>
     <p style="font-size:13px;color:var(--muted)">${esc(t("saved.events", { n: events.length }))}</p>
     <button type="button" class="btn btn-primary" id="icsBtn" ${events.length ? "" : "disabled"}>${esc(t("saved.ics"))}</button>`,
  );
  $("icsBtn")?.addEventListener("click", () => download("extracurricular-deadlines.ics", toICS(events)));
}

function showReport(a: Activity | undefined, suggest = false) {
  openModal(
    suggest ? t("rep.suggestTitle") : t("rep.title", { name: a?.name ?? "" }),
    `<form id="reportForm" class="form-grid">
      ${suggest ? `<div class="form-group full"><label for="rName">${esc(t("rep.name"))}</label><input id="rName" required /></div><div class="form-group full"><label for="rLink">${esc(t("rep.link"))}</label><input id="rLink" type="url" required placeholder="https://" /></div>` : `<div class="form-group full"><label for="rField">${esc(t("rep.what"))}</label><select id="rField"><option value="dates.app_deadline">${esc(t("rep.o.deadline"))}</option><option value="cost">${esc(t("rep.o.cost"))}</option><option value="eligibility">${esc(t("rep.o.eligibility"))}</option><option value="status">${esc(t("rep.o.status"))}</option><option value="link">${esc(t("rep.o.link"))}</option><option value="">${esc(t("rep.o.other"))}</option></select></div>`}
      <div class="form-group full"><label for="rText">${esc(t(suggest ? "rep.why" : "rep.details"))}</label><textarea id="rText" rows="3" required></textarea></div>
      <div class="form-group full"><label for="rEvidence">${esc(t("rep.evidence"))}</label><input id="rEvidence" type="url" placeholder="https://" /></div>
      <div class="form-group full"><button class="btn btn-primary" type="submit">${esc(t("rep.continue"))}</button></div>
    </form>`,
  );
  $("reportForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const val = (id: string) => (($(id) as HTMLInputElement | null)?.value ?? "").trim();
    const report = buildIssueReport(
      {
        activity_id: suggest ? `new: ${val("rName")}` : a!.id,
        field: suggest ? "new program" : val("rField") || undefined,
        problem: suggest ? `${val("rText")}\nLink: ${val("rLink")}` : val("rText"),
        evidence_url: val("rEvidence") || undefined,
      },
      suggest ? undefined : a,
      { ISSUES_REPO: meta("issues-repo"), FEEDBACK_EMAIL: meta("feedback-email") },
    );
    const target = report.submit_url ?? report.mailto;
    if (target) {
      window.open(target, "_blank", "noopener");
      closeModal();
      toast(t("rep.thanks"));
    } else {
      navigator.clipboard?.writeText(`${report.title}\n\n${report.body}`).catch(() => {});
      toast(t("rep.copied"));
      closeModal();
    }
  });
}

// ---------- ask box (Qwen via /api/parse-query) ----------
async function ask(text: string) {
  $("askHint").textContent = t("ask.thinking");
  try {
    const r = await fetch("/api/parse-query", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
    if (!r.ok) throw new Error(String(r.status));
    const data = (await r.json()) as { filters: SearchFilters; source: string };
    applyFiltersToUI(data.filters);
    const chips = Object.entries(data.filters)
      .filter(([k]) => !["limit", "offset"].includes(k))
      .map(([k, v]) => `<span class="chip">${esc(k.replace(/_/g, " "))}: ${esc(Array.isArray(v) ? v.join(", ") : v)}</span>`)
      .join("");
    $("appliedChips").innerHTML = chips;
    $("askHint").textContent = t(data.source === "llm" ? "ask.llm" : "ask.keyword");
  } catch {
    applyFiltersToUI({ q: text });
    $("askHint").textContent = t("ask.unavailable");
  }
  render();
}

// ---------- how we rank ----------
function showRank() {
  const keys: Key[] = ["rank.unverified", "rank.signals", "rank.commute", "rank.estimated", "rank.longWeekend"];
  openModal(t("rank.title"), `<ul class="rank-list">${keys.map((k) => `<li>${esc(t(k))}</li>`).join("")}</ul>`);
}

// ---------- views ----------
type View = "plan" | "browse";
function showView(v: View) {
  $("view-plan").hidden = v !== "plan";
  $("view-browse").hidden = v !== "browse";
  $("tabPlan").toggleAttribute("aria-current", false);
  $("tabBrowse").toggleAttribute("aria-current", false);
  $(v === "plan" ? "tabPlan" : "tabBrowse").setAttribute("aria-current", "page");
  if (v === "browse") render();
}
function route() {
  const h = location.hash.replace("#", "");
  if (h === "how-we-rank") return showRank();
  showView(h === "browse" ? "browse" : "plan");
}

// ---------- language ----------
function applyLang() {
  applyStatic();
  for (const id of ["grade"]) for (const o of ($(id) as HTMLSelectElement).options) if (o.value) o.textContent = t("grade.n", { n: o.value });
  if (loaded) $("totalBadge").textContent = t("badge.programs", { n: ALL.length });
  else if (!$("totalBadge").dataset.failed) $("totalBadge").textContent = t("loading");
  persist();
  rerenderPlanner();
  render();
}

// ---------- wire up ----------
async function init() {
  wireModal();
  applyStatic();
  initPlanner(() => ALL);
  applyLang();
  route();
  window.addEventListener("hashchange", route);
  $("langBtn").addEventListener("click", () => {
    setLang(getLang() === "en" ? "zh" : "en");
    applyLang();
  });
  $("rankLink").addEventListener("click", (e) => {
    e.preventDefault();
    showRank();
  });
  $("savedBtn").addEventListener("click", showSaved);
  $("suggestBtn").addEventListener("click", () => showReport(undefined, true));
  $("compareBtn").addEventListener("click", showCompare);
  $("clearCmpBtn").addEventListener("click", () => {
    compareSet.clear();
    render();
  });

  try {
    const r = await fetch("/data/activities.json");
    if (!r.ok) throw new Error(String(r.status));
    ALL = (await r.json()) as Activity[];
    loaded = true;
  } catch {
    $("resultStats").removeAttribute("data-i18n");
    $("resultStats").textContent = t("load.fail");
    $("totalBadge").dataset.failed = "1";
    $("totalBadge").textContent = "";
    return;
  }
  $("totalBadge").removeAttribute("data-i18n");
  $("resultStats").removeAttribute("data-i18n");
  $("totalBadge").textContent = t("badge.programs", { n: ALL.length });
  const subj = new Map<string, number>();
  for (const a of ALL) for (const s of a.subjects) subj.set(s, (subj.get(s) ?? 0) + 1);
  $("subject").insertAdjacentHTML(
    "beforeend",
    [...subj.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 60)
      .map(([s]) => s)
      .sort()
      .map((s) => `<option>${esc(s)}</option>`)
      .join(""),
  );

  const cities = Object.keys(CITY_COORDS).sort();
  $("home").insertAdjacentHTML("beforeend", cities.map((c) => `<option value="${esc(c)}">${esc(c.replace(/\b\w/g, (x) => x.toUpperCase()))}</option>`).join(""));
  try {
    const savedHome = localStorage.getItem("ecf_home");
    if (savedHome) ($("home") as HTMLSelectElement).value = savedHome;
  } catch {
    /* ignore */
  }
  $("home").addEventListener("change", () => {
    try {
      localStorage.setItem("ecf_home", ($("home") as HTMLSelectElement).value);
    } catch {
      /* ignore */
    }
  });
  for (const id of ["q", "audience", "grade", "subject", "category", "environment", "organizer", "country", "home", "sort", "verified"]) {
    $(id).addEventListener(id === "q" ? "input" : "change", () => {
      $("appliedChips").innerHTML = "";
      render();
    });
  }
  $("askForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = ($("askInput") as HTMLInputElement).value.trim();
    if (text) void ask(text);
  });
  $("cardsGrid").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
    if (!btn) return;
    const id = btn.closest<HTMLElement>(".card")!.dataset.id!;
    const a = getById(ALL, id)!;
    const act = btn.dataset.act;
    if (act === "save") {
      saved.has(id) ? saved.delete(id) : saved.add(id);
      persist();
      render();
    } else if (act === "cmp") {
      if (compareSet.has(id)) compareSet.delete(id);
      else if (compareSet.size < 3) compareSet.add(id);
      else toast(t("toast.max3"));
      render();
    } else if (act === "why") {
      openWhy.has(id) ? openWhy.delete(id) : openWhy.add(id);
      const box = $(`why-${id}`);
      box.innerHTML = openWhy.has(id) ? whyHtml(a) : "";
      box.classList.toggle("open", openWhy.has(id));
      btn.setAttribute("aria-expanded", String(openWhy.has(id)));
    } else if (act === "report") showReport(a);
  });
  renderWall();
  render();
}

void init();
