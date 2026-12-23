// Responsive screenshots against a local mock Supabase (127.0.0.1:54399) and `next dev -p 3101` with NEXT_PUBLIC_DEMO_MODE=true.
// Output: docs/screenshots/<width>-<light|dark>/<screen>.png and docs/screenshots/overflow-log.json. Resumable; ONLY=quotes,jobs limits screens.
import { createRequire } from "node:module";
import { mkdirSync, statSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const require = createRequire(new URL("../", import.meta.url).pathname);
const { chromium } = require("playwright");
const OUT = new URL("../docs/screenshots", import.meta.url).pathname;
const BASE = "http://127.0.0.1:3101";
const CHROME = process.env.PWCHROME || "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const pages0 = [["dashboard", "/dashboard"], ["inbox", "/inbox"], ["quotes", "/quotes"], ["jobs", "/jobs"], ["invoices", "/invoices"], ["delivery-notes", "/delivery-notes"], ["settings", "/settings"]];
const pages = ONLY ? pages0.filter((p) => ONLY.includes(p[0])) : pages0;
const sizes = [["1536", 1536, 960], ["768", 768, 1024], ["390", 390, 844]];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 86400;
const UID = "a12c0000-0000-4000-8000-0000000000b1";
const user = { id: UID, aud: "authenticated", role: "authenticated", email: "screens@example.test", email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { provider: "email" }, user_metadata: {}, identities: [], created_at: "2026-01-01T00:00:00Z" };
const jwt = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: UID, aud: "authenticated", role: "authenticated", exp, session_id: "11111111-1111-4111-8111-111111111111", aal: "aal1", amr: [{ method: "password", timestamp: exp - 86400 }] })}.sig`;
const session = { access_token: jwt, token_type: "bearer", expires_in: 86400, expires_at: exp, refresh_token: "r", user };
const state = { cookies: [{ name: "sb-127-auth-token", value: "base64-" + b64(session), domain: "127.0.0.1", path: "/", httpOnly: false, secure: false, sameSite: "Lax", expires: exp }], origins: [] };
for (const t of ["light", "dark"]) for (const [w] of sizes) mkdirSync(`${OUT}/${w}-${t}`, { recursive: true });
const LOGF = `${OUT}/overflow-log.json`;
const log = existsSync(LOGF) ? JSON.parse(readFileSync(LOGF, "utf8")) : [];
const isDone = (n, sn, t) => log.some((r) => r.name === n && r.sn === sn && r.theme === t && !r.error);

for (const theme of ["light", "dark"]) for (const [sn, w, h] of sizes) for (const [name, path] of pages) {
  if (isDone(name, sn, theme)) continue;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME }); // one browser per shot: a long-lived one fell over under memory pressure
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, storageState: state, deviceScaleFactor: 1 });
    // The first-login Tooly tour is marked done so it does not navigate away from the screen being shot.
    await ctx.addInitScript(([t, u]) => { try { localStorage.setItem("tolra-theme", t); localStorage.setItem("tolra-tooly-admin-tour-v1-done:" + u, "1"); } catch {} }, [theme, UID]);
    const page = await ctx.newPage();
    await page.goto(BASE + path, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
    await page.waitForSelector("main h1", { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const file = `${OUT}/${sn}-${theme}/${name}.png`;
    for (let a = 0; a < 3; a++) { await page.screenshot({ path: file, fullPage: false }); if (statSync(file).size > 15000) break; await page.waitForTimeout(3000); } // a loading skeleton is tiny: retake
    const m = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, gt: document.documentElement.scrollWidth > window.innerWidth, dark: document.documentElement.classList.contains("dark") }));
    log.push({ name, sn, theme, final: new URL(page.url()).pathname, horizontalOverflowPx: m.over, scrollWidthGtInnerWidth: m.gt, darkClass: m.dark });
  } catch (e) { log.push({ name, sn, theme, error: String(e).slice(0, 120) }); }
  await browser?.close().catch(() => {});
  writeFileSync(LOGF, JSON.stringify(log, null, 1));
}
console.log(log.length, "entries");
