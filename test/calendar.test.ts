import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCalendar, detectLongWeekends, userBlocksToICS, REGIONS, defaultRange, type CalendarEvent } from "../src/core/calendar.js";
import { easterSunday, getHolidays, holidaysForYear } from "../src/core/holidays.js";
import { findExcludedSchool, matchSchool, ONTARIO_BOARDS } from "../src/core/schools.js";

const dateOf = (list: { id: string; date: string }[], id: string) => list.find((h) => h.id === id)?.date;
const lw = (events: CalendarEvent[]) => events.filter((e) => e.kind === "long_weekend").map((e) => `${e.start}..${e.end}`);

// ---------- holidays ----------

test("Easter computus", () => {
  assert.equal(easterSunday(2026), "2026-04-05");
  assert.equal(easterSunday(2027), "2027-03-28");
  assert.equal(easterSunday(2028), "2028-04-16");
});

test("US federal 2026–27 known dates", () => {
  const us27 = holidaysForYear("US", "NY", 2027);
  assert.equal(dateOf(us27, "mlk-day"), "2027-01-18");
  assert.equal(dateOf(us27, "presidents-day"), "2027-02-15");
  assert.equal(dateOf(us27, "memorial-day"), "2027-05-31");
  assert.equal(dateOf(us27, "thanksgiving"), "2027-11-25");
  assert.equal(dateOf(us27, "lincolns-birthday"), "2027-02-12");
  // Observed shifting: Jul 4 2027 is Sunday → Monday; Juneteenth 2027 Saturday → Friday; Christmas 2027 Saturday → Friday.
  assert.equal(dateOf(us27, "independence-day"), "2027-07-05");
  assert.equal(dateOf(us27, "juneteenth"), "2027-06-18");
  assert.equal(dateOf(us27, "christmas"), "2027-12-24");
  assert.equal(dateOf(holidaysForYear("US", "TX", 2026), "thanksgiving"), "2026-11-26");
  // New Year's Day 2028 is Saturday → observed Fri Dec 31 2027 (falls in the window of the previous year).
  assert.ok(getHolidays("US", "NY", "2027-12-01", "2027-12-31").some((h) => h.id === "new-years-day" && h.date === "2027-12-31"));
});

test("US state-specific observances", () => {
  assert.equal(dateOf(holidaysForYear("US", "CA", 2027), "cesar-chavez-day"), "2027-03-31");
  assert.equal(dateOf(holidaysForYear("US", "MA", 2027), "patriots-day"), "2027-04-19");
  assert.equal(dateOf(holidaysForYear("US", "ME", 2027), "patriots-day"), "2027-04-19");
  assert.equal(dateOf(holidaysForYear("US", "NJ", 2027), "good-friday"), "2027-03-26");
  assert.equal(dateOf(holidaysForYear("US", "LA", 2027), "mardi-gras"), "2027-02-09");
  assert.equal(dateOf(holidaysForYear("US", "DC", 2027), "dc-emancipation-day"), "2027-04-16");
  assert.equal(dateOf(holidaysForYear("US", "TX", 2026), "day-after-thanksgiving"), "2026-11-27");
  // Not observed elsewhere
  assert.equal(dateOf(holidaysForYear("US", "NY", 2027), "cesar-chavez-day"), undefined);
  assert.equal(dateOf(holidaysForYear("US", "CA", 2027), "patriots-day"), undefined);
  assert.equal(dateOf(holidaysForYear("US", "NY", 2027), "good-friday"), undefined);
});

test("Canada / Ontario 2026–27 known dates", () => {
  const on27 = holidaysForYear("CA", "ON", 2027);
  assert.equal(dateOf(on27, "family-day"), "2027-02-15");
  assert.equal(dateOf(on27, "good-friday"), "2027-03-26");
  assert.equal(dateOf(on27, "victoria-day"), "2027-05-24");
  assert.equal(dateOf(on27, "canada-day"), "2027-07-01");
  assert.equal(dateOf(on27, "august-civic-holiday"), "2027-08-02");
  assert.equal(on27.find((h) => h.id === "august-civic-holiday")?.statutory, false, "Civic Holiday is not statutory in ON");
  assert.equal(on27.find((h) => h.id === "easter-monday")?.statutory, false);
  // Christmas 2027 Sat → Mon 27; Boxing Day Sun → Tue 28 (no collision)
  assert.equal(dateOf(on27, "christmas"), "2027-12-27");
  assert.equal(dateOf(on27, "boxing-day"), "2027-12-28");
  // 2026: Christmas Fri, Boxing Sat → Mon 28
  assert.equal(dateOf(holidaysForYear("CA", "ON", 2026), "boxing-day"), "2026-12-28");
  assert.equal(dateOf(holidaysForYear("CA", "ON", 2026), "thanksgiving"), "2026-10-12");
  // Provincial differences
  assert.equal(holidaysForYear("CA", "MB", 2027).find((h) => h.id === "family-day")?.name, "Louis Riel Day");
  assert.equal(dateOf(holidaysForYear("CA", "QC", 2027), "victoria-day"), undefined);
  assert.equal(dateOf(holidaysForYear("CA", "QC", 2027), "national-patriots-day"), "2027-05-24");
  assert.equal(dateOf(holidaysForYear("CA", "QC", 2027), "fete-nationale"), "2027-06-24");
  assert.equal(holidaysForYear("CA", "BC", 2027).find((h) => h.id === "august-civic-holiday")?.name, "British Columbia Day");
  assert.equal(dateOf(holidaysForYear("CA", "QC", 2027), "family-day"), undefined);
});

test("REGIONS: 50 states + DC + 13 provinces/territories", () => {
  assert.equal(REGIONS.filter((r) => r.country === "US").length, 51);
  assert.equal(REGIONS.filter((r) => r.country === "CA").length, 13);
  assert.ok(REGIONS.every((r) => r.name));
});

// ---------- long weekends ----------

test("detectLongWeekends: Friday holiday, Monday holiday, 4-day, plain weekend", () => {
  // 2026-11-20 is a Friday; 2027-02-12 Fri + 2027-02-15 Mon
  const out = detectLongWeekends(["2026-11-20", "2027-02-12", "2027-02-15"], "2026-11-01", "2027-03-01");
  assert.deepEqual(out.map((e) => `${e.start}..${e.end}`), ["2026-11-20..2026-11-22", "2027-02-12..2027-02-15"]);
  assert.ok(out.every((e) => e.kind === "long_weekend" && e.title === "Long weekend"));
  assert.deepEqual(detectLongWeekends([], "2026-11-01", "2026-11-30"), [], "weekends alone are not long weekends");
});

test("detectLongWeekends: breaks are not long weekends; edge clipping", () => {
  const march = ["2027-03-15", "2027-03-16", "2027-03-17", "2027-03-18", "2027-03-19"];
  assert.deepEqual(detectLongWeekends(march, "2027-03-01", "2027-03-31"), [], "9-day run is a break");
  const clipped = detectLongWeekends(["2027-02-12", "2027-02-15"], "2027-02-14", "2027-02-28");
  assert.deepEqual(clipped.map((e) => `${e.start}..${e.end}`), ["2027-02-14..2027-02-15"]);
  // Explicit breaks exclude overlapping runs even if short
  assert.deepEqual(detectLongWeekends(["2027-02-12"], "2027-02-01", "2027-02-28", [{ start: "2027-02-12", end: "2027-02-12" }]), []);
});

test("TDSB secondary: Nov 20 PA long weekend, Feb 12–15 four-day weekend, Easter 4-day", () => {
  const r = buildCalendar({ country: "CA", region: "ON", school: "TDSB", from: "2026-11-01", to: "2027-04-30" });
  assert.equal(r.schoolMatch, "exact");
  assert.deepEqual(r.board, { id: "tdsb", name: "Toronto District School Board" });
  const weekends = lw(r.events);
  assert.ok(weekends.includes("2026-11-20..2026-11-22"), weekends.join());
  assert.ok(weekends.includes("2027-02-12..2027-02-15"), weekends.join());
  assert.ok(weekends.includes("2027-03-26..2027-03-29"), "Good Friday + Easter Monday");
  assert.ok(!weekends.some((w) => w.startsWith("2026-12") || w.startsWith("2027-03-1")), "winter/March break are not long weekends");
  const breaks = r.events.filter((e) => e.kind === "school_break").map((e) => `${e.title}:${e.start}..${e.end}`);
  assert.ok(breaks.includes("Winter break:2026-12-21..2027-01-01"));
  assert.ok(breaks.includes("March break:2027-03-15..2027-03-19"));
  const pa = r.events.filter((e) => e.kind === "pa_day").map((e) => e.start);
  assert.deepEqual(pa, ["2026-11-20", "2027-02-02", "2027-02-12"], "secondary PA days only");
  assert.ok(r.events.filter((e) => e.kind !== "public_holiday").every((e) => e.certainty === "official" || e.title.startsWith("Summer")));
  assert.ok(r.events.filter((e) => e.kind === "pa_day").every((e) => e.source?.startsWith("https://www.tdsb.on.ca/")));
});

test("panel: elementary uses elementary PA days; HDSB Thanksgiving 4-day weekend", () => {
  const el = buildCalendar({ country: "CA", region: "ON", school: "TDSB", panel: "elementary", from: "2027-01-01", to: "2027-01-31" });
  assert.deepEqual(el.events.filter((e) => e.kind === "pa_day").map((e) => e.start), ["2027-01-15"]);
  assert.ok(lw(el.events).includes("2027-01-15..2027-01-17"));
  const h = buildCalendar({ country: "CA", region: "ON", school: "Halton District School Board", from: "2026-10-01", to: "2026-10-31" });
  assert.ok(lw(h.events).includes("2026-10-09..2026-10-12"));
});

test("estimated / unverified fields carry through", () => {
  const w = buildCalendar({ country: "CA", region: "ON", school: "WCDSB", from: "2026-11-01", to: "2027-03-31" });
  const school = w.events.filter((e) => e.kind === "school_break" || e.kind === "pa_day");
  assert.ok(school.length > 0 && school.every((e) => e.certainty === "unverified"), "WCDSB draft calendar");
  const y = buildCalendar({ country: "CA", region: "ON", school: "YCDSB", from: "2027-06-01", to: "2027-07-31" });
  const summer = y.events.find((e) => e.title.startsWith("Summer"));
  assert.equal(summer?.start, "2027-07-01"); // last day Jun 28 + PA Jun 29–30
  assert.equal(summer?.certainty, "estimated");
  assert.ok(!lw(y.events).some((x) => x.startsWith("2027-06-29")), "trailing PA days run into summer, not a long weekend");
});

test("events are clipped to [from, to]", () => {
  const r = buildCalendar({ country: "CA", region: "ON", school: "TDSB", from: "2026-12-28", to: "2027-01-10" });
  const winter = r.events.find((e) => e.title === "Winter break");
  assert.deepEqual([winter?.start, winter?.end], ["2026-12-28", "2027-01-01"]);
  assert.ok(r.events.every((e) => e.start >= "2026-12-28" && e.end <= "2027-01-10"));
});

// ---------- school matching ----------

test("matchSchool: exact board names and acronyms", () => {
  assert.deepEqual(matchSchool("TDSB", "ON"), { boardId: "tdsb", boardName: "Toronto District School Board", confidence: "exact" });
  assert.equal(matchSchool("Toronto District School Board", "ON")?.boardId, "tdsb");
  assert.equal(matchSchool("toronto catholic district school board", "ON")?.boardId, "tcdsb");
  assert.equal(matchSchool("Dufferin-Peel Catholic District School Board", "ON")?.boardId, "dpcdsb");
  assert.equal(matchSchool("Waterloo Region District School Board", "ON")?.boardId, "wrdsb");
  assert.equal(matchSchool("Waterloo Catholic District School Board", "ON")?.confidence, "exact");
  assert.equal(matchSchool("yrdsb", "on")?.boardId, "yrdsb");
});

test("matchSchool: area inference → board confidence, Catholic routing", () => {
  assert.deepEqual(matchSchool("Unionville High School, Markham", "ON"), { boardId: "yrdsb", boardName: "York Region District School Board", confidence: "board" });
  assert.equal(matchSchool("St. Robert Catholic High School, Markham", "ON")?.boardId, "ycdsb");
  assert.equal(matchSchool("Our Lady of Mount Carmel, Mississauga", "ON")?.boardId, "dpcdsb");
  assert.equal(matchSchool("Bayview Secondary, Richmond Hill", "ON")?.boardId, "yrdsb");
  assert.equal(matchSchool("Stouffville District SS", "ON")?.boardId, "yrdsb", "'St' inside a word is not Catholic");
  assert.equal(matchSchool("Holy Trinity, Oakville", "ON")?.boardId, "hcdsb");
  assert.equal(matchSchool("Kitchener-Waterloo Collegiate", "ON")?.boardId, "wrdsb");
  assert.equal(matchSchool("St. Mary's, Kitchener", "ON")?.boardId, "wcdsb");
  assert.equal(matchSchool("North York school", "ON")?.boardId, "tdsb");
  assert.equal(matchSchool("Pickering High School", "ON")?.boardId, "ddsb");
  assert.equal(matchSchool("Brampton Centennial SS", "ON")?.confidence, "board");
});

test("matchSchool: none when unsure, wrong region, or special calendar", () => {
  assert.equal(matchSchool("Marc Garneau Collegiate", "ON"), null);
  assert.equal(matchSchool("St. Joseph's", "ON"), null, "Catholic name without area");
  assert.equal(matchSchool("TDSB", "BC"), null);
  assert.equal(matchSchool("", "ON"), null);
  assert.equal(matchSchool("Lincoln High School", "CA"), null);
  assert.equal(matchSchool("Markville SS, Markham", "ON"), null, "early-start secondary");
  assert.equal(findExcludedSchool("Markville Secondary School")?.calendar, "early-start secondary");
  assert.equal(findExcludedSchool("Bill Crothers SS")?.calendar, "balanced");
  assert.equal(findExcludedSchool("Maple Leaf PS, Toronto"), null, "generic word alone is not enough");
  assert.equal(findExcludedSchool("Winchester Junior and Senior PS, Toronto"), null, "different area");
  assert.equal(matchSchool("Winchester Junior and Senior PS, Toronto", "ON")?.boardId, "tdsb");
  assert.equal(matchSchool("Winchester Public School, Whitby", "ON"), null, "DDSB modified calendar");
  assert.equal(ONTARIO_BOARDS.boards.length, 12);
  assert.equal(ONTARIO_BOARDS.schema, "recess.board-calendar.v1");
});

// ---------- fallback ----------

test("unmatched school → estimated breaks, never official school dates", () => {
  for (const q of [
    { country: "CA" as const, region: "ON", school: "Some Private Academy", from: "2026-11-27", to: "2027-04-30" },
    { country: "CA" as const, region: "BC", from: "2026-11-27", to: "2027-02-27" },
    { country: "US" as const, region: "CA", school: "Lincoln High", from: "2026-11-27", to: "2027-02-27" },
    { country: "US" as const, region: "NY", from: "2027-09-01", to: "2028-01-15" },
  ]) {
    const r = buildCalendar(q);
    assert.equal(r.schoolMatch, "none");
    assert.equal(r.board, null);
    const schoolish = r.events.filter((e) => e.kind !== "public_holiday");
    assert.ok(schoolish.length > 0);
    assert.ok(schoolish.every((e) => e.certainty === "estimated"), `${q.region}: ${schoolish.filter((e) => e.certainty !== "estimated").map((e) => e.id)}`);
    assert.ok(r.events.some((e) => e.kind === "school_break" && e.title === "Winter break"));
  }
  const on = buildCalendar({ country: "CA", region: "ON", from: "2027-03-01", to: "2027-03-31" });
  assert.ok(on.events.some((e) => e.title === "March break" && e.start === "2027-03-15" && e.certainty === "estimated"));
  assert.equal(on.events.filter((e) => e.kind === "pa_day").length, 0, "PA days vary by board; not estimated");
  const us = buildCalendar({ country: "US", region: "TX", from: "2026-11-20", to: "2026-11-30" });
  assert.ok(lw(us.events).includes("2026-11-26..2026-11-29"), "Thanksgiving + day after");
});

test("defaultRange is today + 3 months", () => {
  assert.deepEqual(defaultRange("2026-11-27"), { from: "2026-11-27", to: "2027-02-27" });
});

// ---------- ICS ----------

test("userBlocksToICS: valid all-day events with exclusive DTEND", () => {
  const ics = userBlocksToICS([
    { id: "b1", title: "Robotics camp, week 1; advanced", start: "2026-12-21", end: "2026-12-24", hoursPerWeek: 20 },
    { id: "b2", title: "Reading", start: "2027-03-15", end: "2027-03-15" },
    { id: "b3", title: "A".repeat(120), start: "2027-12-31", end: "2027-12-31" },
  ]);
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"));
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 3);
  assert.equal(ics.match(/END:VEVENT/g)?.length, 3);
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20261221\r\nDTEND;VALUE=DATE:20261225"));
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20270315\r\nDTEND;VALUE=DATE:20270316"));
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20271231\r\nDTEND;VALUE=DATE:20280101"), "year rollover");
  assert.ok(ics.includes("SUMMARY:Robotics camp\\, week 1\\; advanced"));
  assert.ok(ics.includes("DESCRIPTION:About 20 hours per week"));
  assert.ok(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75), "lines folded");
  assert.throws(() => userBlocksToICS([{ id: "bad", title: "x", start: "2027-01-05", end: "2027-01-01" }]), RangeError);
  assert.equal(userBlocksToICS([]).match(/VEVENT/g), null);
});
