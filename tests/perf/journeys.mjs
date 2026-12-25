/**
 * BOUNDARY (tests only): times what a person does inside a page, not only opening it: records opened and closed, a long list searched and
 * filtered, everything ticked, and ten menu pages tapped one after another without waiting.
 * Inputs: session.mjs's options (--device desktop|phone uses the same profiles as bench.mjs), --times N (each journey N times), --hold ms (how long a finger rests), --only words
 * (journeys whose name has one of them), --out file. The app must be a production build on loopback.
 * Outputs: a printed table and JSON. For each step: `ms` from the browser receiving the tap, key or choice to the answer being on the screen
 * (the next frame after it), `freeze` the longest time the page could not answer anything, `busy` and `script` the processor and JavaScript time
 * it cost, and the requests it made. A step whose answer never came has ms null and is listed as failed; the exit code is then 1.
 * Must not change: it opens, filters and ticks only. Nothing is saved: session.mjs stops any change before it is sent.
 */
import { writeFileSync } from "node:fs";
import { USEFUL, app, arg, counted, device, machineLoad, start } from "./session.mjs";

const TIMES = Number(arg("times", "3")), ONLY = arg("only", "").split(",").filter(Boolean);
const s = await start(), { page, log } = s, results = [], failed = [], halted = [];

/**
 * One step. `act` does it; `done` runs in the page on every frame and says whether the answer is on the screen; it is given `value`, and `before`
 * (the list's own count and the page's text length as the step began). `calm`: how long to let its requests finish afterwards.
 */
async function step(name, run, act, done, { value, limit = 90_000 } = {}) {
  await page.evaluate(([code, given]) => {
    const w = window, check = new Function("value", "before", `return (${code})(value, before);`);
    // The list's own count stands in one button, found once and kept: reading a very long page's text on every frame would be measured as the app's work.
    const said = /^Select all ([\d,]+) filtered$/, count = () => { let n = w.__countAt; if (!n?.isConnected || !said.test(n.textContent.trim())) n = w.__countAt = [...document.querySelectorAll("main button")].find((x) => said.test(x.textContent.trim())); return n ? Number(said.exec(n.textContent.trim())[1].replace(/,/g, "")) : NaN; };
    const before = { count: count(), rows: document.querySelectorAll("main input[type=checkbox]").length }; w.__count = count;
    w.__long = []; w.__taps = []; const m = w.__step = { t0: 0, t1: 0 };
    const begin = () => { if (!m.t0) m.t0 = performance.now(); };
    for (const kind of ["click", "keydown", "input", "change"]) addEventListener(kind, begin, { capture: true, once: true });
    const tick = () => { if (w.__step !== m || m.t1) return; let ok = false; try { ok = m.t0 && check(given, before); } catch { ok = false; } if (ok) requestAnimationFrame(() => { m.t1 = performance.now(); }); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, [done.toString(), value ?? null]);
  const from = log.length, a = await s.metrics(); let trouble;
  await act().catch((error) => { trouble = String(error.message).split("\n")[0].slice(0, 160); });
  const ok = !trouble && await page.waitForFunction(() => window.__step.t1 > 0, null, { polling: 50, timeout: limit }).then(() => true, () => false);
  await s.calm(250, 8_000); await page.waitForTimeout(60);
  const b = await s.metrics(), m = await page.evaluate(() => { const { t0, t1 } = window.__step; return { t0, t1, long: window.__long.filter(([at, took]) => at + took >= t0).map(([, took]) => took), tap: Math.max(0, ...window.__taps.filter(([at]) => at >= t0 - 50).map(([, took]) => took)) }; });
  const made = counted(log.slice(from));
  results.push({ name, run, ms: ok ? Math.round(m.t1 - m.t0) : null, freeze: Math.round(Math.max(0, ...m.long)), frozen: Math.round(m.long.reduce((x, y) => x + y - 50, 0)), tap: Math.round(m.tap), busy: Math.round((b.TaskDuration - a.TaskDuration) * 1_000), script: Math.round((b.ScriptDuration - a.ScriptDuration) * 1_000), requests: made.requests, identical: made.identical, trouble, slowest: made.slowest, refused: made.refused, kinds: made.kinds });
  console.error(`${Math.round(performance.now() / 1_000)} s  ${name}: ${ok ? Math.round(m.t1 - m.t0) : null} ms`);
  if (!ok) failed.push(`${name} (time ${run}): ${trouble ?? "the answer never came"}`);
  return ok;
}
/** Playwright waits until the page can answer, so a frozen page needs patience here: the freeze itself is what is being measured. */
const PATIENCE = 60_000;
/** --hold N: the finger stays on the glass N ms, as a person's does (about 90); without it a tap takes no time at all, which hides whatever begins at the press. */
const HOLD = Number(arg("hold", "0")), touch = HOLD ? await page.context().newCDPSession(page) : null;
const heldTap = async (locator) => {
  await locator.tap({ trial: true, timeout: PATIENCE });
  const box = await locator.boundingBox(), touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints });
  await page.waitForTimeout(HOLD);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};
const tap = (locator) => async () => { await locator.waitFor({ timeout: PATIENCE }); if (touch) await heldTap(locator); else if (device === "phone") await locator.tap({ timeout: PATIENCE }); else await locator.click({ timeout: PATIENCE }); };
const main = page.locator("main"), button = (name) => main.getByRole("button", { name }).filter({ visible: true }).first();
/** A list page's own button by its words. A lookup by role asks about every element of the page: on the longest list that took over 100 s on a phone. */
const tapNamed = (name) => async () => {
  const found = (await page.evaluateHandle((re) => [...document.querySelectorAll("main button")].find((n) => new RegExp(re).test(n.textContent.trim()) && n.getClientRects().length) ?? null, name.source)).asElement();
  if (!found) throw new Error(`no button ${name}`);
  if (device === "phone") await found.tap({ timeout: PATIENCE }); else await found.click({ timeout: PATIENCE });
};
/** An open dialog that has finished reading what it shows. */
const dialogReady = (text) => { const d = [...document.querySelectorAll('[role="dialog"]')].at(-1); return d && d.getAttribute("data-state") !== "closed" && new RegExp(text).test(d.textContent + [...d.querySelectorAll("input,textarea,select")].map((n) => n.value).join(" ")) && !/Loading/.test(d.textContent) && !d.querySelector("[aria-busy=true],.animate-pulse"); };
const dialogGone = () => ![...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].some((d) => d.offsetParent !== null || d.getClientRects().length);
const closeDialog = async () => { const close = page.getByRole("dialog").last().getByRole("button", { name: /^(Close|Cancel)$/ }).filter({ visible: true }).first(); if (await close.count()) await tap(close)(); else await page.keyboard.press("Escape"); };
async function open(name, run, opener, text) {
  if (await step(`${name}: open`, run, tap(opener), dialogReady, { value: text })) await step(`${name}: close`, run, closeDialog, dialogGone);
  if (await page.getByRole("dialog").count()) { await page.keyboard.press("Escape"); await page.waitForTimeout(400); }
}
const visit = async (path) => { if (new URL(page.url()).pathname !== path || (await page.getByRole("dialog").count())) await s.go(path); await s.shown(path); await s.calm(400); };
/** The list shows another number of records than before, or another choice is on when the number happens to be the same. */
const listChanged = (value, before) => { const n = window.__count(); return Number.isFinite(n) ? n !== before.count : [...document.querySelectorAll("main button[aria-pressed=true],main button[data-active=true]")].some((b) => b.textContent.startsWith(value ?? "\0")); };

const LISTS = [["/quotes", "quotes"], ["/invoices", "invoices"], ["/jobs", "jobs"]];
const journeys = {
  "a job": async (run) => { await visit("/jobs"); await open("a job", run, button(/^Worksheet/), "J-?\\d"); },
  "machines for a job": async (run) => { await visit("/jobs"); await open("machines for a job", run, button(/^Machines( for .*)?$/), "J-?\\d"); },
  "a quote": async (run) => { await visit("/quotes"); await open("a quote", run, button(/^View$/), "QUO-\\d[^]*£"); },
  "an invoice": async (run) => { await visit("/invoices"); await open("an invoice", run, main.locator("*", { hasText: /INV-\d/ }).getByRole("button", { name: /^View$/ }).filter({ visible: true }).last(), "£"); },
  "customer picker": async (run) => {
    await visit("/quotes");
    const ready = () => [...document.querySelectorAll("select")].some((x) => x.getClientRects().length && x.options.length > 5 && /Select customer/.test(x.options[0].textContent));
    if (!(await step("customer picker: open with its names", run, tap(button(/New quote/)), ready))) return;
    const select = page.locator("select").filter({ hasText: "Select customer" }).filter({ visible: true }).first(), pick = await select.evaluate((x) => x.options[Math.floor(x.options.length / 2)].value);
    await step("customer picker: choose one", run, () => select.selectOption(pick), (value) => [...document.querySelectorAll("select")].some((x) => x.getClientRects().length && x.value === value), { value: pick });
    await page.keyboard.press("Escape"); const leave = page.getByRole("button", { name: /^(Discard|Leave|Close without saving|Yes)/ }).filter({ visible: true }).first(); if (await leave.count()) await leave.click().catch(() => undefined);
    await s.go("/dashboard");
  },
  "search": async (run) => {
    await visit("/dashboard");
    // The search in the top bar: a box on a computer, behind a button on a phone. The name goes in at once, so the time starts with the last key.
    const bar = page.locator("header"), box = page.locator('input[role="combobox"][aria-label="Search"],[role="dialog"] input[role="combobox"]').filter({ visible: true }).first();
    if (!(await box.count())) { await tap(bar.getByRole("button", { name: /search/i }).filter({ visible: true }).first())(); await box.waitFor({ timeout: 8_000 }); } else await box.click();
    const found = (value) => [...document.querySelectorAll('[data-testid="global-search-result"],[role="listbox"] [role="option"]')].some((n) => n.getClientRects().length && new RegExp(value, "i").test(n.textContent));
    await step("search: a customer's name typed", run, () => box.fill("Fenwold"), found, { value: "Fenwold" });
    // On a phone the box covers the menu button, so it has to be closed.
    const shut = page.getByRole("button", { name: "Close search" }).filter({ visible: true }).first(); if (await shut.count()) await tap(shut)(); else { await box.fill(""); await page.keyboard.press("Escape"); } await page.waitForTimeout(300);
  },
  "long list": async (run) => {
    for (const [path, what] of LISTS) {
      await visit(path);
      await step(`${what}: show Archived`, run, tapNamed(/^Archived \(/), listChanged, { value: "Archived" });
      await step(`${what}: show All`, run, tapNamed(/^All$/), listChanged, { value: "All" });
      const look = page.locator('main [role="group"][aria-label="Look up by date and name"] select').first();
      // The customer with the most records: the list to draw is as long as it gets.
      const most = await look.evaluate((x) => [...x.options].map((o) => [o.value, Number(/\((\d+)\)$/.exec(o.textContent)?.[1] ?? 0)]).sort((a, b) => b[1] - a[1])[0][0]).catch(() => null);
      if (most) { await step(`${what}: look up a customer`, run, () => look.selectOption(most, { timeout: PATIENCE }), listChanged); await step(`${what}: every customer again`, run, () => look.selectOption("", { timeout: PATIENCE }), listChanged); }
      if (await page.evaluate(() => Number.isFinite(window.__count()))) { await step(`${what}: tick everything`, run, tapNamed(/^Select all [\d,]+ filtered$/), () => { const boxes = [...document.querySelectorAll("main input[type=checkbox]")]; return boxes.length > 1 && boxes.filter((b) => b.checked).length >= boxes.length - 2; }); await step(`${what}: untick everything`, run, tapNamed(/^Clear selection$/), () => ![...document.querySelectorAll("main input[type=checkbox]")].some((b) => b.checked)); }
      await step(`${what}: show Open`, run, tapNamed(/^Open \(/), listChanged, { value: "Open" });
    }
  },
};
for (let run = 1; run <= TIMES; run++) {
  for (const [name, journey] of Object.entries(journeys)) {
    if (ONLY.length && !ONLY.some((word) => name.includes(word))) continue;
    const before = failed.length;
    await journey(run).catch((error) => failed.push(`${name} (time ${run}): ${String(error.message).split("\n")[0].slice(0, 160)}`));
    // What a failed step left open must not spoil the next journey.
    if (failed.length > before) { halted.push(...(await s.stopped())); await page.goto(`${app}/dashboard`).catch(() => undefined); await s.shown("/dashboard", 60_000); await s.calm(); }
  }
  console.error(`${device} ${run}/${TIMES}`);
}

// Ten pages, each tapped before the one before it has opened. The last one tapped must be the one shown, with its own heading and records, and stay.
const rapid = [];
if (!ONLY.length || ONLY.includes("rapid")) for (const last of ["/invoices", "/jobs", "/customers"]) try {
  await visit(last); const heading = await main.locator("h1").first().textContent(); await visit("/dashboard");
  const order = ["/jobs", "/quotes", "/customers", "/schedule", "/invoices", "/rfq", "/delivery-notes", "/dashboard", "/purchase-orders"].filter((p) => p !== last).concat(last === "/dashboard" ? [] : ["/suppliers"]).slice(0, 9).concat(last), from = log.length, errors = s.errors.length, a = await s.metrics();
  // On a phone the menu can shut by itself while it is being used, when a page tapped earlier arrives (the person opens it again): counted, not failed.
  let shut = 0;
  for (const path of order) for (let attempt = 1; ; attempt++) try {
    const link = await s.link(path); if (device === "phone") await link.tap({ timeout: 2_500 }); else await link.click({ noWaitAfter: true }); break;
  } catch (error) { if (device !== "phone" || attempt === 4) throw error; shut += 1; }
  const t = Date.now(), ms = await s.shown(last), calm = await s.calm(600, 20_000), b = await s.metrics();
  await page.waitForTimeout(2_000);
  const end = await page.evaluate((re) => ({ path: location.pathname, heading: document.querySelector("main h1")?.textContent ?? "", own: new RegExp(re).test(document.querySelector("main")?.textContent ?? ""), alert: [...document.querySelectorAll('main [role="alert"]')].map((n) => n.textContent.trim()).filter(Boolean).join(" | ").slice(0, 160) }), USEFUL[last]);
  const right = end.path === last && end.heading === heading && end.own && !end.alert && s.errors.length === errors;
  rapid.push({ last, pages: order.length, right, menuShut: shut, ms, settledMs: calm ? Date.now() - t - 2_600 : null, busy: Math.round((b.TaskDuration - a.TaskDuration) * 1_000), ...counted(log.slice(from)), ...end });
  if (!right) failed.push(`ten pages quickly, ending on ${last}: ${JSON.stringify({ ...end, wanted: heading, errors: s.errors.slice(errors) })}`);
} catch (error) { failed.push(`ten pages quickly, ending on ${last}: ${String(error.message).split("\n")[0].slice(0, 160)}`); }
const stopped = [...halted, ...(await s.stopped())]; await s.browser.close();

const middle = (xs) => { const got = xs.filter((x) => typeof x === "number").sort((a, b) => a - b); return got.length ? got[(got.length - 1) >> 1] : null; };
const table = [...new Set(results.map((r) => r.name))].map((name) => { const g = results.filter((r) => r.name === name); return { name, ...Object.fromEntries(["ms", "freeze", "frozen", "tap", "busy", "script", "requests", "identical"].map((key) => [key, middle(g.map((r) => r[key]))])), worstMs: Math.max(...g.map((r) => r.ms ?? Infinity)), worstFreeze: Math.max(...g.map((r) => r.freeze)) }; });
writeFileSync(arg("out", `tests/perf/.state/journeys-${device}.json`), JSON.stringify({ app, device, times: TIMES, machineLoad: machineLoad(), table, rapid, results, errors: s.errors, stopped, failed }));
console.table(table); console.table(rapid.map(({ last, pages, right, menuShut, ms, settledMs, busy, requests, identical }) => ({ last, pages, right, menuShut, ms, settledMs, busy, requests, identical })));
console.log(`machine load ${machineLoad()}, page errors ${s.errors.length}, changes stopped ${stopped.length}`, [...new Set([...s.errors, ...stopped])].slice(0, 8)); for (const f of failed) console.log(` FAILED ${f}`);
process.exit(failed.length || s.errors.length ? 1 : 0);
