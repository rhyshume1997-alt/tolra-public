/**
 * BOUNDARY (tests only): does Tolra stay light when it is left open all day? Goes round the menu again and again, then sits still, then comes back.
 * Inputs: session.mjs's options, plus --laps N (0 for none), --idle seconds, --idlePages a,b ("" for none), --returns page:seconds,page:seconds
 * ("" for none), --out file; so each part can be run by itself. About 9 minutes for all of it. The app must be a production build on loopback.
 * Outputs: a printed table and JSON: memory, page elements and listeners after each lap (garbage collected first) with their rise per lap; the
 * requests and processor time while nothing is touched; and the requests made by leaving the app and coming back, with how many were identical.
 * Must not change: pages are only ever opened by the menu, so nothing is reloaded between laps (a reload would hide a leak); it saves nothing.
 */
import { writeFileSync } from "node:fs";
import { app, arg, counted, device, machineLoad, short, start } from "./session.mjs";

const LAPS = Number(arg("laps", "8")), IDLE = Number(arg("idle", "75"));
const ROUND = ["/jobs", "/schedule", "/jobs", "/customers", "/quotes", "/rfq", "/sales-orders", "/delivery-notes", "/invoices", "/dashboard"];
const s = await start({ inbox: true }), { page, log } = s, startedAt = Date.now();
const failures = []; const visit = async (path) => { const ms = await s.go(path); if (ms === null) failures.push({ path, second: Math.round((Date.now() - startedAt) / 1000), why: await s.held(path) }); return ms; };

const laps = [{ lap: 0, ms: null, pages: {}, ...(await s.memory()) }];
for (let lap = 1; lap <= LAPS; lap++) {
  const from = log.length, before = await s.metrics(), pages = {}; let ms = 0;
  for (const path of ROUND) { const took = await visit(path); pages[path] = took; ms += took ?? 0; await s.calm(300, 8_000); }
  const after = await s.metrics();
  laps.push({ lap, ms, busyMs: Math.round((after.TaskDuration - before.TaskDuration) * 1_000), requests: log.length - from, pages, ...(await s.memory()) });
  console.error(`lap ${lap}/${LAPS}`);
}
/** The usual rise per lap (the middle of the steps), leaving out the first lap, which fills the app's own kept lists. */
const rise = (key) => { const steps = laps.slice(2).map((x, i) => x[key] - laps[i + 1][key]).sort((a, b) => a - b); return steps.length ? Number(steps[steps.length >> 1].toFixed(2)) : null; };
const last = laps.at(-1), first = laps[1];
const growth = LAPS && Object.fromEntries(["heapMB", "nodes", "listeners"].map((key) => [key, { perLap: rise(key), sinceFirstLap: Number((last[key] - first[key]).toFixed(2)) }]));

const idle = [];
for (const path of arg("idlePages", "/dashboard,/jobs,/schedule,/inbox").split(",").filter(Boolean)) {
  try { await visit(path); } catch (error) { failures.push({ path, why: String(error.message).slice(0, 120) }); continue; }
  await s.calm(1_500, 20_000); const from = log.length, a = await s.metrics(); await page.waitForTimeout(IDLE * 1_000); const b = await s.metrics();
  idle.push({ path, seconds: IDLE, ...counted(log.slice(from)), busyMs: Math.round((b.TaskDuration - a.TaskDuration) * 1_000), scriptMs: Math.round((b.ScriptDuration - a.ScriptDuration) * 1_000), layouts: b.LayoutCount - a.LayoutCount, styles: b.RecalcStyleCount - a.RecalcStyleCount, urls: log.slice(from).map((r) => short(r).slice(0, 180)) });
  console.error(`idle on ${path}`);
}

// Leaving the app and coming back: the page is told it is hidden, then shown and focused again (the browser sends both, in this order). `away`: how
// long, by the page's own clock, so the app's "asked not long ago" rules (30 seconds for the return pair, 10 minutes for the full recheck) see real gaps.
await page.evaluate(() => { let hidden = false; Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") }); Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden }); window.__away = (value) => { hidden = value; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); window.dispatchEvent(new Event(value ? "blur" : "focus")); }; });
const returns = [];
for (const [path, away] of arg("returns", "/dashboard:2,/jobs:2,/schedule:2,/jobs:40").split(",").filter(Boolean).map((x) => [x.split(":")[0], Number(x.split(":")[1])])) {
  if (new URL(page.url()).pathname !== path) { await visit(path); } await s.calm(1_500, 20_000);
  await page.evaluate(() => window.__away(true)); await page.waitForTimeout(away * 1_000);
  const from = log.length, a = await s.metrics(), t = Date.now();
  await page.evaluate(() => window.__away(false)); await page.waitForTimeout(400); const calm = await s.calm(800, 15_000), b = await s.metrics();
  returns.push({ path, awaySeconds: away, ...counted(log.slice(from)), settledMs: calm ? Date.now() - t - 800 : null, busyMs: Math.round((b.TaskDuration - a.TaskDuration) * 1_000), urls: log.slice(from).map((r) => short(r).slice(0, 180)) });
}
const stopped = await s.stopped(); await s.browser.close();

const out = { app, device, machineLoad: machineLoad(), laps, growth, idle, returns, errors: s.errors, failures, stopped };
writeFileSync(arg("out", "tests/perf/.state/soak.json"), JSON.stringify(out));
console.log("Memory after each time round"); console.table(laps.map(({ lap, ms, busyMs, requests, heapMB, nodes, listeners, documents }) => ({ lap, ms, busyMs, requests, heapMB, nodes, listeners, documents }))); console.log("Rise per lap", JSON.stringify(growth));
console.log("Left open, nothing touched"); console.table(idle.map(({ path, seconds, requests, identical, busyMs, scriptMs, layouts, styles }) => ({ path, seconds, requests, identical, busyMs, scriptMs, layouts, styles })));
console.log("Coming back to the app"); console.table(returns.map(({ path, awaySeconds, requests, identical, settledMs, busyMs }) => ({ path, awaySeconds, requests, identical, settledMs, busyMs })));
console.log(`machine load ${machineLoad()}, page errors ${s.errors.length}, pages that never showed their records ${failures.length}, changes stopped ${stopped.length}`, [...new Set([...s.errors, ...stopped])].slice(0, 6), failures.slice(0, 6));
