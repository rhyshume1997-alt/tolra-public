/**
 * BOUNDARY (tests only): times Tolra as a person using it sees it, against a production build and the disposable local database.
 * Inputs: --app URL (loopback), --state file written by seed.ts, --device desktop|phone, --runs N, --role, --company N, --out file, --routes a,b.
 * Outputs: JSON with, for every route and visit (first, again), the milliseconds from the tap to: feedback (something visibly changed), title (the
 * page's own heading), useful (the page's real records on screen) and fresh (checked against the database: no "updating" mark, no request open for
 * 400 ms), plus requests, bytes, layout shift and long tasks. Writes nothing to the app: it signs in and moves between pages only.
 */
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { trustArgs } from "./trust.mjs";
const { chromium } = createRequire(import.meta.url)("@playwright/test");

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const app = arg("app", "https://localhost:3443");
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(app)) throw new Error("loopback only");
const device = arg("device", "desktop"), runs = Number(arg("runs", "3")), role = arg("role", "admin");
const state = JSON.parse(readFileSync(arg("state", "tests/perf/.state/today.json"), "utf8"));
const company = (state.companies ?? state)[Number(arg("company", "0"))];
const login = (company.logins ?? company.users).find((u) => u.role === role);
// "Real records are on screen": text only that page's rows can produce.
const USEFUL = {
  "/dashboard": "£\\s?[1-9]", "/numbers": "Received[^]*£\\s?[1-9]", "/quotes": "QUO-\\d", "/sales-orders": "No sales orders yet|SO-?\\d", "/rfq": "Outstanding \\([1-9]", "/jobs": "J-?\\d{3,}",
  "/schedule": "(CNC|Mill|Lathe)", "/time": "\\d+(\\.\\d+)?\\s?h|\\d:\\d\\d", "/invoices": "INV-\\d", "/approval": ".{40}", "/purchase-orders": "PO-?\\d", "/delivery-notes": "DLN-?\\d",
  "/customers": "\\d+ (customers|records)|@example\\.test|Edit", "/suppliers": "@example\\.test|Edit", "/inbox": "@example\\.test|From|Subject", "/reports": ".{60}",
};
const all = ["/numbers", "/quotes", "/jobs", "/invoices", "/schedule", "/time", "/approval", "/purchase-orders", "/delivery-notes", "/customers", "/suppliers", "/rfq", "/sales-orders", "/dashboard"];
const routes = arg("routes", all.join(",")).split(",");
const PROFILE = device === "phone"
  ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, cpu: 4, net: { latency: 100, downloadThroughput: 4_000_000 / 8, uploadThroughput: 1_500_000 / 8 } }
  : { viewport: { width: 1440, height: 900 }, cpu: 1, net: { latency: 25, downloadThroughput: 40_000_000 / 8, uploadThroughput: 10_000_000 / 8 } };

/** Runs inside the page: watches every frame from the tap onwards. */
function watcher() {
  const w = window;
  w.__cls = 0; w.__long = 0; w.__longMax = 0;
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) w.__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { w.__long += e.duration - 50; w.__longMax = Math.max(w.__longMax, e.duration); } }).observe({ type: "longtask", buffered: true }); } catch {}
  w.__inp = 0;
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) w.__inp = Math.max(w.__inp, e.duration); }).observe({ type: "event", durationThreshold: 16, buffered: true }); } catch {}
  w.__arm = (path, useful) => {
    const re = new RegExp(useful); const m = { path };
    const main = () => document.querySelector("main");
    const h1 = () => main()?.querySelector("h1")?.textContent ?? "";
    const before = { h1: h1(), url: location.pathname, node: main()?.querySelector("h1") };
    const pend = () => document.querySelector(`a[href="${path}"]`)?.className ?? "";
    let beforeClass = pend(), dialog = !!document.querySelector('[role="dialog"]');
    m.start = 0; w.__m = m;
    addEventListener("click", (e) => { if (!m.start && e.target.closest?.(`a[href="${path}"]`)) { m.start = performance.now(); beforeClass = pend(); dialog = !!document.querySelector('[role="dialog"]'); w.__cls = 0; w.__long = 0; w.__longMax = 0; w.__inp = 0; } }, { capture: true });
    const tick = () => {
      if (w.__m !== m) return;
      if (m.start) {
        const t = performance.now() - m.start, there = location.pathname === path;
        if (m.feedback === undefined && (there || pend() !== beforeClass || (dialog && document.querySelector('[role="dialog"]')?.getAttribute("data-state") !== "open"))) m.feedback = t;
        const fresh = there && main()?.querySelector("h1") && main().querySelector("h1") !== before.node;
        if (m.title === undefined && fresh) m.title = t;
        if (m.useful === undefined && fresh && re.test(main().textContent)) m.useful = t;
        const updating = /Updating the (list|figures)/.test(main()?.textContent ?? "") || [...(main()?.querySelectorAll('[role="status"]') ?? [])].some((n) => /Loading/.test(n.textContent) && n.offsetParent) || main()?.querySelector(".animate-pulse,[aria-busy=true],[inert]");
        if (m.useful !== undefined && !updating) { m.settledAt ??= t; } else m.settledAt = undefined;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
}

const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH || "/opt/pw-browsers/chromium", args: trustArgs() });
const results = [];
for (let run = 0; run < runs; run++) {
  const { cpu, net, ...ctx } = PROFILE;
  const context = await browser.newContext({ ...ctx, extraHTTPHeaders: { "x-real-ip": `10.9.${process.pid % 250}.${run + 1}` } });
  await context.addInitScript(watcher);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  const open = new Set(); let log = [], lastDone = 0;
  cdp.on("Network.requestWillBeSent", (e) => { if (/^(data|blob)/.test(e.request.url)) return; if (e.request.method !== "OPTIONS") open.add(e.requestId); log.push({ id: e.requestId, url: e.request.url, method: e.request.method, type: e.type, bytes: 0, prefetch: !!(e.request.headers["Next-Router-Prefetch"] || e.request.headers["next-router-prefetch"]) }); });
  const done = (e) => { open.delete(e.requestId); lastDone = Date.now(); const r = log.find((x) => x.id === e.requestId); if (r) r.bytes = e.encodedDataLength ?? 0; };
  cdp.on("Network.loadingFinished", done); cdp.on("Network.loadingFailed", done);
  const errors = []; page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  await page.goto(`${app}/login`);
  await page.getByLabel("Username or email").fill(login.email);
  await page.getByLabel("Password", { exact: true }).fill(login.password);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, ...net });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  const count = () => {
    const l = log; const db = l.filter((r) => /:54443\/(rest|auth|storage)/.test(r.url) && r.method !== "OPTIONS");
    const key = (r) => `${r.method} ${r.url}`; const seen = new Map(); for (const r of db.filter((x) => x.method !== "POST" || /rpc/.test(x.url))) seen.set(key(r), (seen.get(key(r)) ?? 0) + 1);
    return { requests: l.filter((r) => r.method !== "OPTIONS").length, preflights: l.filter((r) => r.method === "OPTIONS").length, db: db.length, dup: [...seen.values()].reduce((a, n) => a + n - 1, 0), api: l.filter((r) => r.url.includes(":3443/api/")).length, rsc: l.filter((r) => /_rsc=/.test(r.url)).length, js: l.filter((r) => /\.js(\?|$)/.test(r.url)).reduce((a, r) => a + r.bytes, 0), bytes: l.reduce((a, r) => a + r.bytes, 0), urls: process.env.URLS ? l.map((r) => `${r.method} ${r.url.replace(/^https:\/\/[^/]+/, "")}`.slice(0, 260)) : undefined };
  };
  const quiet = async (limit = 10_000) => { const t0 = Date.now(); while (Date.now() - t0 < limit) { if (!open.size && Date.now() - lastDone > 400) return true; await page.waitForTimeout(50); } return false; };
  const settle = async (visit, path) => {
    const t0 = Date.now(); let m;
    do { m = await page.evaluate(() => ({ ...window.__m, now: performance.now(), cls: window.__cls, long: window.__long, longMax: window.__longMax })).catch(() => ({})); await page.waitForTimeout(60); } while (!(m.settledAt !== undefined) && Date.now() - t0 < 12_000);
    const calm = await quiet(); m = await page.evaluate(() => ({ ...window.__m, now: performance.now(), cls: window.__cls, long: window.__long, longMax: window.__longMax, inp: window.__inp }));
    results.push({ run, visit, path, feedback: m.feedback, title: m.title, useful: m.useful, fresh: m.settledAt, calm: calm ? m.now - m.start - 400 : null, cls: m.cls, long: m.long, longMax: m.longMax, inp: m.inp, ...count(), errors: errors.splice(0) });
    if (process.env.DEBUG) { const x = results.at(-1); console.error(visit, path, 'fb', Math.round(x.feedback ?? -1), 'title', Math.round(x.title ?? -1), 'useful', Math.round(x.useful ?? -1), 'fresh', Math.round(x.fresh ?? -1), 'calm', x.calm, 'db', x.db, 'req', x.requests, x.errors.join('|')); if (x.fresh === undefined) console.error('   ', (await page.evaluate(() => { const q = document.querySelector('main'); return [...q.querySelectorAll('.animate-pulse,[aria-busy=true],[inert]')].slice(0, 3).map((n) => n.outerHTML.slice(0, 120)).join(' ## ') + ' TEXT ' + (q.textContent.match(/.{40}(Loading|Updating).{40}/)?.[0] ?? q.textContent.replace(/\s+/g, ' ').slice(0, 300)); }))); }
  };
  // The first dashboard after signing in: a full page load.
  log = []; const t0 = Date.now();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/(select-role|dashboard)/, { timeout: 60_000 });
  if (page.url().includes("select-role")) { await page.getByRole("button", { name: /Continue as Admin|Continue as Office|Continue as Workshop/ }).first().click(); await page.waitForURL(/\/dashboard/); }
  await page.waitForFunction((re) => new RegExp(re).test(document.querySelector("main")?.textContent ?? ""), USEFUL["/dashboard"], { polling: "raf", timeout: 60_000 }).catch(() => undefined);
  const usefulAt = Date.now() - t0; await quiet();
  const vit = await page.evaluate(() => new Promise((r) => { let lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); setTimeout(() => r({ lcp, cls: window.__cls, long: window.__long }), 100); }));
  results.push({ run, visit: "sign-in", path: "/dashboard", useful: usefulAt, calm: Date.now() - t0 - 500, ...vit, ...count(), errors: errors.splice(0) });
  for (const visit of ["first", "again"]) for (const path of routes) {
    if (device === "phone") { await page.getByRole("button", { name: "Open menu" }).click(); await page.waitForTimeout(700); }
    const nav = device === "phone" ? page.getByRole("dialog") : page.locator("aside"); const link = nav.locator(`a[href="${path}"]`);
    if (!(await link.count())) { if (visit === "first" && !run) console.error(`no menu link for ${path}`); if (device === "phone") await page.keyboard.press("Escape"); continue; }
    log = []; await page.evaluate(([p, u]) => window.__arm(p, u), [path, USEFUL[path] ?? ".{40}"]);
    if (device === "phone") await link.tap(); else { await link.hover(); await page.waitForTimeout(60); await link.click(); }
    await settle(visit, path);
  }
  // A page opened afresh (a bookmark, a refresh): the browser's own paint measures.
  for (const path of arg("reload", "/dashboard,/numbers,/jobs,/invoices").split(",").filter(Boolean)) {
    log = []; const t1 = Date.now(); await page.goto(`${app}${path}`, { waitUntil: "commit" });
    await page.waitForFunction((re) => new RegExp(re).test(document.querySelector("main")?.textContent ?? ""), USEFUL[path] ?? ".{40}", { polling: "raf", timeout: 20_000 }).catch(() => undefined);
    const useful = Date.now() - t1; await quiet();
    const v = await page.evaluate(() => new Promise((r) => { let lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); setTimeout(() => r({ lcp, cls: window.__cls, long: window.__long, longMax: window.__longMax }), 100); }));
    results.push({ run, visit: "reload", path, useful, calm: Date.now() - t1 - 500, ...v, ...count(), errors: errors.splice(0) });
  }
  await context.close();
  console.error(`${device} run ${run + 1}/${runs} done`);
}
await browser.close();
writeFileSync(arg("out", "tests/perf/.state/bench.json"), JSON.stringify({ device, role, company: company.slug, results }));
const pct = (xs, p) => { const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]) : null; };
const rows = []; for (const visit of ["sign-in", "first", "again", "reload"]) for (const path of new Set(results.filter((r) => r.visit === visit).map((r) => r.path))) { const g = results.filter((r) => r.visit === visit && r.path === path); const f = (k, p = 0.5) => pct(g.map((r) => r[k]), p); rows.push({ visit, path, feedback: f("feedback"), title: f("title"), useful: f("useful"), useful95: f("useful", 0.95), fresh: f("fresh"), calm: f("calm"), db: f("db"), dup: f("dup"), api: f("api"), rsc: f("rsc"), kb: Math.round(f("bytes") / 1024), longMax: f("longMax"), inp: f("inp"), lcp: f("lcp"), cls: g.map((r) => r.cls ?? 0).sort((a, b) => a - b)[g.length >> 1]?.toFixed(3), err: g.flatMap((r) => r.errors).length }); }
console.table(rows);
