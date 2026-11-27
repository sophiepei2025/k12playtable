/**
 * Single seam between the web UI and the WS-A / WS-C core modules.
 * The UI imports calendar / school / recommend / homepage APIs ONLY from here.
 *
 * Swap at merge time: replace the line below with
 *   export * from "../core/calendar.js";
 *   export * from "../core/schools.js";
 *   export * from "../core/recommend.js";
 *   export * from "../core/homepage.js";
 * and delete ./stubs.ts.
 */
export * from "./stubs.js";
