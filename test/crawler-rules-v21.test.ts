/**
 * Regression tests for crawler rules v2.1. Every input below is a sentence or line layout taken
 * from a real official page in the 2026-12-14 pilot, where the v2 rules got it wrong.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseDates,
  dateCandidatesFromText,
  extractRulesFromPage,
  extractRulesMultiPage,
  nameTokens,
  normalizeProposedDate,
  pageRelevance,
} from "../scripts/crawl/rules.js";
import { mergeRuleAndLlm, normalizeCitizenship, normalizeLlmField } from "../scripts/crawl/v2.js";

const TODAY = "2026-12-14";
const dates = (text: string, url = "https://example.org/apply") => chooseDates(dateCandidatesFromText(text, url, TODAY).candidates, TODAY);

test("dates: each date gets its own label within one sentence (Bezos)", () => {
  const r = dates("Applications opened on November 19, 2026 and close on January 12, 2027.");
  assert.equal(r.app_open?.value, "2026-11-19");
  assert.equal(r.app_deadline?.value, "2027-01-12");
});

test("dates: 'Opens:' is an open date, not a deadline (COSMOS)", () => {
  const r = dates("Online Application Opens: January 6, 2027, at 8:00 AM\nOnline Application Closes: February 5, 2027, at 5:00 PM");
  assert.equal(r.app_open?.value, "2027-01-06");
  assert.equal(r.app_deadline?.value, "2027-02-05");
});

test("dates: an application period range gives open and deadline (Bank of America)", () => {
  const r = dates("The application period is December 14, 2026, through February 15, 2027.");
  assert.equal(r.app_open?.value, "2026-12-14");
  assert.equal(r.app_deadline?.value, "2027-02-15");
});

test("dates: 'open until' is a deadline (AFRL)", () => {
  const r = dates("Applications will open October 12th, 2026, and remain open until January 11th, 2027, 23:59:59 US/Central.");
  assert.equal(r.app_open?.value, "2026-10-12");
  assert.equal(r.app_deadline?.value, "2027-01-11");
});

test("dates: table rows with the label after the date (Diamond Challenge)", () => {
  const r = dates("September 16 | Submission Window Opens\nJanuary 14 | Submission Deadline (5PM EST)");
  assert.equal(r.app_deadline?.value, "2027-01-14");
  assert.equal(r.app_deadline?.year_inferred, true);
});

test("dates: label on the line above (Shad apply page)", () => {
  const r = dates("Application deadline:\nJanuary 6, 2027, at 11:59 p.m. ET");
  assert.equal(r.app_deadline?.value, "2027-01-06");
});

test("dates: session range under a 'program dates' heading (Shad)", () => {
  const r = dates("2027 program dates\nAll live-in options\nJuly 4–30 · 27 days on campus");
  assert.equal(r.start?.value, "2027-07-04");
  assert.equal(r.end?.value, "2027-07-30");
});

test("dates: a bare range with no keyword is ignored (CMU cost page)", () => {
  const r = dates("May 6 - May 21, 2027");
  assert.equal(r.start, undefined);
  assert.equal(r.app_deadline, undefined);
});

test("dates: past cycles are dropped, not rolled into next year", () => {
  assert.equal(dates("Our 2024 Brower Youth Awards application opened January 8th.").app_open, undefined);
  assert.equal(dates("The Summer Challenge closed August 31.").app_deadline, undefined);
  assert.equal(dates("Our application deadline for submission is March 31, 2026, at 11:59 p.m. Pacific Time.").app_deadline, undefined);
});

test("dates: reference-letter and payment deadlines are not the application deadline (McGill)", () => {
  assert.equal(dates("The deadline to submit reference letters is March 28, 2027.").app_deadline, undefined);
  assert.equal(dates("The deadline for the tuition deposit is April 2, 2027.").app_deadline, undefined);
});

test("dates: several upcoming deadlines keep alternatives; the earliest is proposed", () => {
  const r = dates("Pascal, Cayley and Fermat registration deadline: February 11, 2027\nEuclid registration deadline: March 11, 2027");
  assert.equal(r.app_deadline?.value, "2027-02-11");
  assert.deepEqual(r.app_deadline?.alternatives, ["2027-03-11"]);
});

test("dates: deadlines on a /scholarships page lose to the program's own deadline (FIRST / Shad)", () => {
  const all = [
    ...dateCandidatesFromText("Deadline: January 31, 2027, at 11:59 p.m. ET", "https://example.org/scholarships", TODAY).candidates,
    ...dateCandidatesFromText("Application deadline: February 6, 2027, at 11:59 p.m. ET", "https://example.org/apply", TODAY).candidates,
  ];
  assert.equal(chooseDates(all, TODAY).app_deadline?.value, "2027-02-06");
});

test("money: prizes, scholarships and degree funding never make a program 'paid'", () => {
  const url = "https://example.org/x";
  assert.equal(extractRulesFromPage("Scholarships range from $1,000 to $60,000 and are intended to offset the cost of attending college.", url, "", TODAY).fee_type, undefined);
  assert.equal(extractRulesFromPage("It covers up to $10,000 per year (for 4 years) toward the cost of a degree.", url, "", TODAY).fee_type, undefined);
  const camp = extractRulesFromPage("The program fee is $4,500 USD for the four-week residential session.", url, "", TODAY);
  assert.equal(camp.fee_type?.value, "paid");
  assert.deepEqual(camp.cost?.value, { min: 4500, max: 4500, currency: "USD" });
});

test("money: 'free to apply' is not a free program; 'free to enter' is", () => {
  const url = "https://example.org/x";
  assert.equal(extractRulesFromPage("Free to apply · Applications close January 6, 2027 at 11:59 p.m. ET", url, "", TODAY).fee_type, undefined);
  assert.equal(extractRulesFromPage("Open to students worldwide, these awards are free to enter and offer cash prizes up to $2,000.", url, "", TODAY).fee_type?.value, "free");
  assert.equal(extractRulesFromPage("Interns earn $18/hr during the eight-week summer program.", url, "", TODAY).fee_type?.value, "stipend");
});

test("grades: class words, levels and ordinal lists", () => {
  const url = "https://example.org/eligibility";
  const g = (t: string) => extractRulesFromPage(t, url, "", TODAY).grades?.value;
  assert.deepEqual(g("High school junior or senior during program participation (applicants can be rising juniors or seniors)."), [11, 12]);
  assert.deepEqual(g("Upper Elementary Level (Grades 4 – 6)\nMiddle Level (Grades 7 – 9)\nHigh School Level (Grades 10 – 12)"), [6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(g("You must be in high school between 10th and 11th grade. When filling out the application, you should be in 10th or 11th grade."), [10, 11]);
  assert.deepEqual(g("Who can apply: 9th Grade 10th Grade 11th Grade 12th Grade"), [9, 10, 11, 12]);
  assert.equal(g("Only 15% of students in Canada complete Grade 12 physics."), undefined);
});

test("citizenship: every country in the sentence (ExploraVision)", () => {
  const r = extractRulesFromPage("Entrants must be United States or Canadian citizens and living within the United States or Canada.", "https://example.org/faq", "", TODAY);
  assert.deepEqual(r.citizenship?.value, ["US", "CA"]);
  assert.equal(r.international_ok?.value, false);
});

test("relevance: same-domain pages about something else are skipped", () => {
  const ctx = { name: "Bennington College Young Writers Awards", link: "https://www.bennington.edu/events/young-writers-awards" };
  assert.equal(pageRelevance({ url: ctx.link, text: "" }, ctx), 3);
  assert.equal(pageRelevance({ url: "https://www.bennington.edu/admissions/apply/financing-your-education/tuition-and-fees", text: "Bennington tuition and fees for undergraduates" }, ctx), 0);
  assert.equal(pageRelevance({ url: "https://www.bennington.edu/young-writers/faq", text: "Young Writers Awards FAQ" }, ctx), 1);
  assert.equal(pageRelevance({ url: "https://www.mcgill.ca/404", text: "McGill Summer Academy" }, { name: "McGill Summer Academy", link: "https://www.mcgill.ca/summeracademy/" }), 0);
  // a whole-site record: every page on the host counts
  assert.equal(pageRelevance({ url: "https://afrlscholars.usra.edu/scholarsprogram/eligibility", text: "Must be a US Citizen" }, { name: "Air Force Research Laboratory (AFRL) Scholars Program", link: "https://afrlscholars.usra.edu/" }), 1);
  // same program slug on a sibling subdomain
  assert.equal(pageRelevance({ url: "https://www.jhuapl.edu/education/stem-outreach/aspire/eligibility-requirements", text: "" }, { name: "ASPIRE Internship Program", link: "https://secwww.jhuapl.edu/stem/aspire/" }), 2);
  assert.ok(nameTokens("Air Force Research Laboratory (AFRL) Scholars Program").includes("afrl"));
});

test("multi-page: org /about pages don't set grades or 'free' for a program", () => {
  const r = extractRulesMultiPage(
    [
      { url: "https://www.bnl.gov/about", text: "Our programs serve students in grades 1 to 12 and college, and are free of charge to everyone." },
      { url: "https://www.bnl.gov/education/programs/hsrp", text: "High School Research Program: open to students in grades 10 through 12." },
    ],
    TODAY,
    { name: "Brookhaven High School Research Program", link: "https://www.bnl.gov/education/programs/hsrp" },
  );
  assert.deepEqual(r.grades?.value, [10, 11, 12]);
  assert.equal(r.fee_type, undefined);
});

test("LLM dates follow the same cycle rules", () => {
  assert.deepEqual(normalizeProposedDate("2026-09-15", "Submissions are due September 15", TODAY), { iso: "2027-09-15", year_inferred: true });
  assert.deepEqual(normalizeProposedDate("2025-03-31", "Take Home Exam (posted March 1, 2025, due March 31, 2025)", TODAY), { stale: true });
  assert.deepEqual(normalizeLlmField("app_deadline", "2024-04-30", "Applications due April 30, 2024", TODAY), { drop: "past cycle: the quoted date has already passed" });
  assert.deepEqual(normalizeLlmField("app_open", "2026-10-12", "Applications will open October 12th, 2026", TODAY), { value: "2026-10-12" });
  assert.deepEqual(normalizeCitizenship(["US", "permanent resident", "non-US citizen with employment authorization"]), ["US"]);
  assert.deepEqual(normalizeLlmField("grades", [3, 4, 5, 6, 7], "For grades 3 and up.", TODAY), { value: [6, 7] });
});

test("merge: an LLM value that is one of several deadlines on the page is 'medium', not a conflict", () => {
  const rules = {
    app_deadline: { value: "2027-01-27", quote: "Deadline for schools in India – January 27, 2027", source_url: "u", alternatives: ["2027-02-11", "2027-04-22"] },
  };
  const llm = { app_deadline: { value: "2027-04-22", quote: "Ordering deadline: Thursday, April 22, 2027", source_url: "u" } };
  const { evidence, conflicts } = mergeRuleAndLlm(rules, llm, new Map());
  assert.equal(conflicts.length, 0);
  assert.equal(evidence.app_deadline?.confidence, "medium");
  assert.match(String(evidence.app_deadline?.note), /several values/);
});
