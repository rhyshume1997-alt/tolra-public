/**
 * BOUNDARY (tests only): what soak.mjs and journeys.mjs share: a signed-in browser on the disposable local app, its menu, and its counters.
 * Inputs: the command line (--app loopback URL, --state file written by seed.ts, --device desktop|phone, --role, --company N).
 * Outputs: `start()` with the page, `go()` (a menu tap, resolved when that page's own records are shown), the request log and Chromium's counters.
 * Must not change: loopback only; it writes nothing to the app; and a request that would change a record in
 * the database is stopped before it leaves the browser (listed by `stopped()`), so a wrong button pressed after a redesign cannot save anything.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { trustArgs } from "./trust.mjs";
const { chromium } = createRequire(import.meta.url)("@playwright/test");

export const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
export const app = arg("app", "https://localhost:3443");
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(app)) throw new Error("loopback only");
export const device = arg("device", "desktop"), role = arg("role", "admin");
/** How busy the machine was (work waiting per processor, last 5 minutes): only compare two runs whose figures are close. */
export const machineLoad = () => Number((loadavg()[1] / cpus().length).toFixed(2));
/** The same two profiles as bench.mjs. */
const PROFILE = device === "phone"
  ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, cpu: 4, net: { latency: 100, downloadThroughput: 4_000_000 / 8, uploadThroughput: 1_500_000 / 8 } }
  : { viewport: { width: 1440, height: 900 }, cpu: 1, net: { latency: 25, downloadThroughput: 40_000_000 / 8, uploadThroughput: 10_000_000 / 8 } };
/** Text only that page's own records can produce (bench.mjs). */
export const USEFUL = {
  "/dashboard": "£\\s?[1-9]", "/quotes": "QUO-\\d", "/sales-orders": "No sales orders yet|SO-?\\d", "/rfq": "Outstanding \\([1-9]", "/jobs": "J-?\\d{3,}", "/schedule": "(CNC|Mill|Lathe)", "/invoices": "INV-\\d",
  "/delivery-notes": "DLN-?\\d", "/customers": "\\d+ (customers|records)|@example\\.test|Edit", "/purchase-orders": "PO-?\\d", "/suppliers": "@example\\.test|Edit", "/inbox": "@example\\.test|From|Subject|inbox", "/numbers": "Received[^]*£\\s?[1-9]", "/time": "\\d+(\\.\\d+)?\\s?h|\\d:\\d\\d", "/approval": ".{40}",
};
/**
 * Runs in the page before the app: how long the main thread was held, the slowest answer to a tap or key, and the two changes to `fetch`.
 * Done here and not by intercepting requests outside the page, because that switches the browser's cache off and would slow every request.
 */
function watcher({ inbox }) {
  const w = window; w.__long = []; w.__taps = []; w.__stopped = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__long.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) w.__taps.push([e.startTime, e.duration]); }).observe({ type: "event", durationThreshold: 16, buffered: true }); } catch {}
  // Calling a database function is a POST even when it only reads: one whose name says it changes something is stopped, and so is every other change.
  const CHANGES = /\/rpc\/(accept|add|approve|assign|book|cancel|clock|confirm|create|delete|despatch|edit|finish|inspect|issue|join|merge|move|pause|post|raise|receive|record|refund|release|remove|reopen|replace|resume|save|send|set|start|submit|switch|undo|update|void|write)(_|\b)/;
  const real = w.fetch.bind(w);
  w.fetch = async (input, init) => {
    const url = String(input?.url ?? input), method = (init?.method ?? input?.method ?? "GET").toUpperCase();
    const changes = !["GET", "HEAD"].includes(method) && (/\/rpc\//.test(url) ? CHANGES.test(url) : /\/rest\/v1\//.test(url) || (/\/storage\/v1\//.test(url) && !/\/object\/(sign|list)\//.test(url)));
    if (changes) { w.__stopped.push(`${method} ${new URL(url, location.href).pathname}`); throw new TypeError("Stopped by the test tool"); }
    // The made-up company has its inbox switched off. This browser alone is told that it is on; the company's own setting is not touched.
    if (!inbox || !/\/rest\/v1\/organization_settings/.test(url)) return real(input, init);
    const answer = await real(input, init); if (!answer.ok) return answer;
    const body = await answer.clone().json().catch(() => null); if (!body) return answer;
    for (const row of [body].flat()) if (Array.isArray(row?.hidden_nav) && !row.hidden_nav.includes("inbox-flow:on")) row.hidden_nav.push("inbox-flow:on");
    return new Response(JSON.stringify(body), { status: answer.status, headers: { "content-type": answer.headers.get("content-type") ?? "application/json" } });
  };
}

export async function start({ inbox = false } = {}) {
  const state = JSON.parse(readFileSync(arg("state", "tests/perf/.state/today.json"), "utf8")), company = (state.companies ?? state)[Number(arg("company", "0"))];
  const login = (company.logins ?? company.users).find((u) => u.role === role);
  const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH || "/opt/pw-browsers/chromium", args: [...trustArgs(), "--js-flags=--expose-gc"] });
  const { cpu, net, ...options } = PROFILE;
  const context = await browser.newContext({ ...options, extraHTTPHeaders: { "x-real-ip": `10.${10 + (process.pid % 200)}.${(process.pid >> 8) % 250}.1` } });
  await context.addInitScript(watcher, { inbox });
  const page = await context.newPage(), cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable"); await cdp.send("Performance.enable", { timeDomain: "timeTicks" });
  const errors = [], log = [], open = new Set(); let lastDone = 0;
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  cdp.on("Network.requestWillBeSent", (e) => { if (/^(data|blob)/.test(e.request.url) || e.request.method === "OPTIONS") return; open.add(e.requestId); log.push({ id: e.requestId, at: Date.now(), method: e.request.method, url: e.request.url, body: e.request.postData ?? "", bytes: 0 }); });
  const done = (e) => { open.delete(e.requestId); lastDone = Date.now(); const r = log.find((x) => x.id === e.requestId); if (r) { r.bytes = e.encodedDataLength ?? 0; r.failed = e.errorText; r.took = Date.now() - r.at; } };
  cdp.on("Network.responseReceived", (e) => { const r = log.find((x) => x.id === e.requestId); if (r) r.status = e.response.status; });
  cdp.on("Network.loadingFinished", done); cdp.on("Network.loadingFailed", done);

  const calm = async (gap = 500, limit = 15_000) => { const t0 = Date.now(); while (Date.now() - t0 < limit) { if (!open.size && Date.now() - lastDone > gap) return true; await page.waitForTimeout(50); } return false; };
  /** Resolves when `path` shows its own records and nothing on it is loading or held still; milliseconds since the call, or null after `limit`. */
  const shown = async (path, limit = 15_000) => {
    const t0 = Date.now();
    const ok = await page.waitForFunction(([p, re]) => { const q = document.querySelector("main"); return location.pathname === p && q?.querySelector("h1") && new RegExp(re).test(q.textContent) && !q.querySelector(".animate-pulse,[aria-busy=true],[inert]"); }, [path, USEFUL[path] ?? ".{40}"], { polling: "raf", timeout: limit }).then(() => true, () => false);
    return ok ? Date.now() - t0 : null;
  };
  /** Why a page is not taken as shown: which mark is still on it, or that its records are missing. */
  const held = (path) => page.evaluate(([p, re]) => { const q = document.querySelector("main"); if (location.pathname !== p) return `at ${location.pathname}`; if (!new RegExp(re).test(q?.textContent ?? "")) return `no records: ${q?.textContent.replace(/\s+/g, " ").slice(0, 160)}`; const n = q.querySelector(".animate-pulse,[aria-busy=true],[inert]"); return n ? `still loading: ${n.outerHTML.slice(0, 160)}` : "shown just after the limit"; }, [path, USEFUL[path] ?? ".{40}"]);
  /** The menu link for a page. On a phone the menu is opened first. */
  const link = async (path) => {
    if (device === "phone") {
      // The menu closes with a short movement: while it goes it is still in the page, and a tap on it would do nothing.
      const menu = page.locator('[role="dialog"][data-state="open"]'), going = page.locator('[role="dialog"][data-state="closed"]');
      await going.waitFor({ state: "detached", timeout: 8_000 }).catch(() => undefined);
      if (!(await menu.count())) await page.locator('header button[aria-label="Open menu"]').tap({ timeout: 40_000 });
      const a = menu.locator(`a[href="${path}"]`); await a.waitFor({ timeout: 2_500 });
      await menu.evaluate((n) => Promise.all(n.getAnimations().map((x) => x.finished.catch(() => undefined))), undefined, { timeout: 2_500 }); return a;
    }
    return page.locator(`aside a[href="${path}"]`);
  };
  const go = async (path) => { const a = await link(path); if (!(await a.count())) throw new Error(`no menu link for ${path}`); if (device === "phone") await a.tap({ timeout: 40_000 }); else await a.click(); return await shown(path, device === "phone" ? 40_000 : 15_000); };
  /** The changes the page tried to make, which were not sent. */
  const stopped = () => page.evaluate(() => window.__stopped);
  const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
  /** Heap, elements and listeners still in use: garbage is collected first, twice, because freeing one page's records can free another's. */
  const memory = async () => { for (let i = 0; i < 2; i++) { await cdp.send("HeapProfiler.collectGarbage"); await page.waitForTimeout(150); } const x = await metrics(); return { heapMB: Number((x.JSHeapUsedSize / 1_048_576).toFixed(2)), nodes: x.Nodes, listeners: x.JSEventListeners, documents: x.Documents }; };

  await page.goto(`${app}/login`);
  await page.getByLabel("Username or email").fill(login.email); await page.getByLabel("Password", { exact: true }).fill(login.password);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, ...net }); await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  await page.getByRole("button", { name: "Sign in", exact: true }).click(); await page.waitForURL(/\/(select-role|dashboard)/, { timeout: 60_000 });
  if (page.url().includes("select-role")) { await page.getByRole("button", { name: /Continue as Admin|Continue as Office|Continue as Workshop/ }).first().click(); await page.waitForURL(/\/dashboard/); }
  await shown("/dashboard", 30_000); await calm();
  return { browser, context, page, cdp, log, open, errors, stopped, calm, shown, held, link, go, metrics, memory, company };
}

/** "GET /rest/v1/jobs?select=..." without the host. */
export const short = (r) => `${r.method} ${r.url.replace(/^https?:\/\/[^/]+/, "")}`;
/** Requests by where they go (ids left out), how many were the same request again (same address, same body), the slowest one, and any refused. */
export function counted(requests) {
  const same = new Map(), kinds = new Map();
  for (const r of requests) { const key = `${short(r)} ${r.body}`; same.set(key, (same.get(key) ?? 0) + 1); const kind = `${r.method} ${new URL(r.url).pathname.replace(/[0-9a-f-]{36}|_next\/static\/.*/g, "*")}`; kinds.set(kind, (kinds.get(kind) ?? 0) + 1); }
  const again = [...same].filter(([, n]) => n > 1).map(([key, n]) => ({ times: n, request: key.slice(0, 200) }));
  const slow = [...requests].sort((a, b) => (b.took ?? Infinity) - (a.took ?? Infinity))[0], name = (r) => ({ request: short(r).slice(0, 160), ms: r.took ?? null, status: r.status ?? null });
  return { requests: requests.length, identical: again.reduce((s, x) => s + x.times - 1, 0), slowest: slow ? name(slow) : null, refused: requests.filter((r) => r.status >= 400).map(name), again, kinds: Object.fromEntries([...kinds].sort((a, b) => b[1] - a[1])) };
}
