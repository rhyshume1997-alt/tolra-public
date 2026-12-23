/**
 * Computed-colour contrast audit of the signed-in app, light and dark, at 1280 / 820 / 390 wide (WCAG 2.2: 4.5:1 text, 3:1 large text,
 * 3:1 text-field boundaries and focus rings). Reads real computed styles (tests/support/contrast-audit.ts). Fails on any violation.
 * Dark mode is the real per-device opt-in: localStorage "tolra-theme" = "dark" (lib/theme-mode.ts), which sets html.dark.
 * CONTRAST_REPORT=<file> writes the per-route/theme/width result as JSON (used for the audit tables); the assertion still applies.
 * Must not change: do not relax a ratio or drop a route to make it pass; fix the colour tokens (app/globals.css, components/ui).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { adminClient, withDb } from "../support/fixtures";
import { auditContrast, auditFocus, type ContrastFinding } from "../support/contrast-audit";
import { deviceContext, VIEWPORTS } from "../support/ui-pr2-screenshots";
import { signIn, world } from "./helpers";

const ROUTES = ["/dashboard", "/jobs", "/quotes", "/invoices", "/customers", "/suppliers", "/sales-orders", "/purchase-orders", "/delivery-notes", "/rfq", "/email", "/inbox", "/approval", "/schedule", "/time", "/numbers", "/reports", "/settings", "/ai-helper", "/admin/users", "/admin/activity", "/admin/compliance", "/admin/data", "/admin/integrations", "/admin/iso", "/customers/complaints", "/jobs/ncr"];
const DIALOGS: Array<[route: string, button: string]> = [["/customers", "New customer"], ["/quotes", "New quote"], ["/jobs", "New job"], ["/invoices", "New invoice"]];
const SHOTS = process.env.CONTRAST_SHOTS; // a directory: also save a screenshot of every audited screen
test.setTimeout(3_000_000);

/** A few ordinary records (one of each) and the company's feature switches on, so the lists, badges and banners that real users see are on screen. */
test.beforeAll(async () => {
  const org = world().tenants.alpha;
  const admin = adminClient();
  const markers = ["reports:on", "reports-revenue:on", "iso-templates:on", "job-time-variance:on", "job-ncr-register:on", "inbox-flow:on", "goods-in:on", "complaints:on", "supplier-bills:on", "supplier-quotes:on", "sales-orders:on"];
  await withDb((db) => db.query("update public.organization_settings set hidden_nav = (select coalesce(array_agg(distinct x), '{}') from unnest(coalesce(hidden_nav,'{}') || $2::text[]) x) where organization_id = $1", [org.id, markers]));
  const c = "Hartley Precision Ltd";
  await admin.from("customers").insert({ organization_id: org.id, name: c, email: "accounts@hartley.example.test", phone: "01000 000000", contact_name: "Pat Contact" });
  await admin.from("suppliers").insert({ organization_id: org.id, name: "Northern Steel Supplies", email: "sales@northern.example.test" });
  await admin.from("quotes").insert([{ status: "draft", quote_ref: "QUO-0001" }, { status: "sent", quote_ref: "QUO-0002" }, { status: "accepted", quote_ref: "QUO-0003" }].map((q) => ({ organization_id: org.id, customer: c, description: "Manifold block", total_value: 392, vat_enabled: false, valid_until: "2099-12-31", ...q })));
  await admin.from("jobs").insert([{ job_no: "J-0001", stage: "material" }, { job_no: "J-0002", stage: "complete" }].map((j) => ({ organization_id: org.id, customer: c, description: "Manifold block", due_date: "2020-01-05", date_required: "2020-01-05", ...j })));
  await admin.from("sales_orders").insert({ organization_id: org.id, so_number: "SO-0001", customer: c });
  await admin.from("purchase_orders").insert({ organization_id: org.id, po_ref: "PO-0001", po_number: "PO-0001", supplier: "Northern Steel Supplies" });
  await admin.from("delivery_notes").insert({ organization_id: org.id, dn_number: "DN-0001", customer: c, status: "pending" });
  await admin.from("invoices").insert([{ invoice_ref: "INV-0001", status: "draft" }, { invoice_ref: "INV-0002", status: "sent" }].map((i) => ({ organization_id: org.id, customer: c, subtotal: 50, vat: 0, total: 50, vat_enabled: false, due_date: "2020-01-31", ...i })));
});

test("every screen meets WCAG 2.2 contrast in light and dark at phone, tablet and desktop widths", async ({ browser }) => {
  const report: Array<{ route: string; theme: string; width: number; checked: number; violations: number; cannotCompute: number; worst: number | null; findings: ContrastFinding[] }> = [];
  for (const theme of ["light", "dark"] as const) {
    for (const vp of VIEWPORTS) {
      const context = await deviceContext(browser, vp, `http://localhost:${process.env.E2E_PORT ?? 3001}`);
      await context.addInitScript((mode) => { try { localStorage.setItem("tolra-theme", mode); } catch { /* none */ } }, theme);
      const page = await context.newPage();
      await signIn(page, world().tenants.alpha.users.admin);
      const targets: Array<[string, string | null]> = [...ROUTES.map((r): [string, string | null] => [r, null]), ...DIALOGS.map(([r, b]): [string, string | null] => [r, b])];
      for (const [route, button] of targets) {
        if (process.env.CONTRAST_ONLY && !`${route}+${button}`.includes(process.env.CONTRAST_ONLY)) continue; // a debugging filter; the suite runs every route
        await page.goto(route, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
        if (button) { await page.getByRole("button", { name: button }).first().click({ timeout: 8000 }).catch(() => {}); await page.getByRole("dialog").first().waitFor({ timeout: 5000 }).catch(() => {}); }
        await page.waitForTimeout(button ? 1500 : 600); // a dialog's open animation and field transitions have finished
        if (theme === "dark") expect(await page.evaluate(() => document.documentElement.classList.contains("dark")), `${route}: dark class`).toBe(true);
        const result = await auditContrast(page);
        const focus = button ? [] : await auditFocus(page);
        const findings = [...result.violations, ...focus];
        const name = `${route}${button ? `+${button}` : ""}`;
        if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${theme}-${vp.width}-${name.replace(/\W+/g, "_")}.png`) }).catch(() => {}); }
        report.push({ route: name, theme, width: vp.width, checked: result.checked, violations: findings.length, cannotCompute: result.cannotCompute.length, worst: findings.length ? Math.min(...findings.map((f) => f.ratio)) : null, findings });
        if (button) await page.keyboard.press("Escape");
      }
      await context.close();
    }
  }
  if (process.env.CONTRAST_REPORT) writeFileSync(process.env.CONTRAST_REPORT, JSON.stringify(report, null, 1));
  const bad = report.filter((r) => r.violations);
  expect(bad.map((r) => `${r.theme} ${r.width} ${r.route}: ${r.findings.slice(0, 3).map((f) => `${f.kind} ${f.ratio}<${f.need} "${f.text}" ${f.fg} on ${f.bg}`).join(" | ")}`), `${bad.length} of ${report.length} screens have contrast violations`).toEqual([]);
});
