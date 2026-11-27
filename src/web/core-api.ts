/**
 * Single seam between the web UI and the WS-A / WS-C core modules.
 * The UI imports calendar / school / recommend / homepage APIs ONLY from here.
 *
 * Wired to the real core modules (stubs removed at merge):
 *   export * from "../core/calendar.js";
 *   export * from "../core/schools.js";
 *   export * from "../core/recommend.js";
 *   export * from "../core/homepage.js";
 */
export * from "../core/calendar.js";
export * from "../core/schools.js";
export * from "../core/recommend.js";
export * from "../core/homepage.js";
