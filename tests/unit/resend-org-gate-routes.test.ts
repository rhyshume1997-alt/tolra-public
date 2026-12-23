/**
 * Every company-mail route that can choose Resend asks resendAllowedFor (the deployment names the company in EMAIL_RESEND_ORG_IDS and
 * Resend lists the sender domain as verified): the e-mail send and approve routes, the chase approval, the job send and the Resend choice
 * offered to an admin. A company that is not named never sends as EMAIL_FROM: the e-mail becomes a draft, or the explicit choice is refused.
 * Mocks only: sign-in, the database, Microsoft's token (none) and Resend's HTTP. Source pins list who still uses the platform's Resend on purpose.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "../support/fake-db";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ db: null as unknown, role: "office", sends: [] as unknown[] }));
vi.mock("@/lib/server/auth", async (original) => ({
  ...(await original<typeof import("@/lib/server/auth")>()),
  requireProfile: async (roles: string[]) => roles.includes(h.role) ? { supabase: h.db, user: { id: "u-1" }, profile: { id: "u-1", organization_id: "org-a", role: h.role }, session: { support: false } } : NextResponse.json({ error: "Forbidden" }, { status: 403 }),
}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => h.db }));
vi.mock("@/lib/integrations/microsoft/token-source", () => ({ getDelegatedAccessToken: async () => null }));
vi.mock("resend", () => ({ Resend: class { emails = { send: async (payload: unknown) => { h.sends.push(payload); return { data: { id: "msg" }, error: null }; } }; } }));

import { POST as chase } from "@/app/api/chase/approve/route";
import { POST as sendJob } from "@/app/api/send-job/route";
import { GET as providerOptions } from "@/app/api/email/provider-options/route";

const DRAFT = "11111111-1111-4111-8111-111111111111", FAILED = "22222222-2222-4222-8222-222222222222", JOB = "33333333-3333-4333-8333-333333333333";
const reviewed = { to: "customer@example.test", subject: "Invoice INV-1", body: "Hello,\n\nPlease check invoice INV-1.\n" };
let db: FakeDb & { rpc: ReturnType<typeof vi.fn> };
const post = (route: string, body: object) => new Request(`https://app.test${route}`, { method: "POST", headers: { origin: "https://app.test", "content-type": "application/json" }, body: JSON.stringify(body) });
const chaseBody = () => ({ history_id: DRAFT, expected_to: reviewed.to, expected_subject: reviewed.subject, expected_body: reviewed.body });
const resendPlatform = (allowed: string) => {
  vi.stubEnv("EMAIL_PROVIDER", ""); vi.stubEnv("VERCEL_ENV", ""); vi.stubEnv("RESEND_API_KEY", "re_fake_gate"); vi.stubEnv("EMAIL_FROM", "Tolra <office@example.test>");
  vi.stubEnv("EMAIL_RESEND_ORG_IDS", allowed);
  // The only HTTP call that isn't a send is Resend's own domain list, with the sender's domain verified: the org list is what decides.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ name: "example.test", status: "verified" }] }), { status: 200 })));
};

beforeEach(() => {
  h.role = "office"; h.sends = [];
  db = Object.assign(new FakeDb({
    email_history: [{ id: DRAFT, organization_id: "org-a", to_email: reviewed.to, subject: reviewed.subject, body: reviewed.body, status: "drafted", related_to_type: "invoice", related_to_id: "invoice-a" }],
    chase_sends: [{ organization_id: "org-a", draft_history_id: DRAFT, invoice_id: "invoice-a", status: "drafted" }],
    invoices: [{ id: "invoice-a", organization_id: "org-a", customer: "Customer A", invoice_ref: "INV-1", status: "sent", total: 120, amount_paid: 0, credited_amount: 0, refunded_amount: 0 }],
    customers: [{ id: "customer-a", organization_id: "org-a", name: "Customer A", email: reviewed.to }],
    jobs: [{ id: JOB, organization_id: "org-a", customer: "Customer A", customer_email: reviewed.to }],
    user_profiles: [{ organization_id: "org-a", email: "office@example.test" }], chase_pauses: [], email_schedules: [],
  }), { rpc: vi.fn(async (name: string) => name === "reserve_job_email" ? { data: { history_id: "job-h", status: "drafted", replay: false }, error: null } : { data: { recorded: true }, error: null }) });
  h.db = db;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("a company the deployment does not name never sends as the platform's address", () => {
  it("chase approval: no provider (the draft stays), nothing sent through Resend", async () => {
    resendPlatform("org-other");
    const res = await chase(post("/api/chase/approve", chaseBody()));
    expect(res.status).toBe(409);
    expect((await res.json()).status).toBe("no_provider");
    expect(h.sends).toEqual([]);
    expect(db.rows("email_history").find((r) => r.id === DRAFT)!.status).toBe("drafted");
  });
  it("chase approval: an admin's explicit Resend choice for a failed message is refused too", async () => {
    resendPlatform("org-other"); h.role = "admin";
    db.rows("email_history").push({ id: FAILED, organization_id: "org-a", status: "failed", related_to_type: "invoice", related_to_id: "invoice-a" });
    const res = await chase(post("/api/chase/approve", { ...chaseBody(), provider: "resend" }));
    expect(res.status).toBe(503);
    expect(h.sends).toEqual([]);
  });
  it("job send: refused, nothing reserved, saved or sent through Resend", async () => {
    resendPlatform("org-other");
    const res = await sendJob(post("/api/send-job", { job_id: JOB, recipient_email: reviewed.to, subject: "Job sheet", body: "Synthetic.", idempotency_key: "gate-job-0001" }));
    expect(h.sends).toEqual([]);
    expect(db.rpc).not.toHaveBeenCalledWith("reserve_job_email", expect.anything());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ status: "failed", code: "no_provider" });
  });
  it("the Resend choice is not offered to an admin of that company, and is offered once the company is named", async () => {
    resendPlatform("org-other"); h.role = "admin";
    expect(await (await providerOptions()).json()).toEqual({ admin: true, resend: false });
    resendPlatform("org-a");
    expect(await (await providerOptions()).json()).toEqual({ admin: true, resend: true });
  });
  it("a named company still sends: the chase goes through Resend", async () => {
    resendPlatform("org-a");
    const res = await chase(post("/api/chase/approve", chaseBody()));
    expect(res.status).toBe(200);
    expect(h.sends).toHaveLength(1);
  });
});

describe("every route that can choose Resend asks resendAllowedFor", () => {
  const read = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  it("the chase approval, the job send, the e-mail send and approve routes and the Resend choice", () => {
    expect(read("app/api/chase/approve/route.ts")).toContain("selectProvider(org, { resendAllowed: (o) => resendAllowedFor(o) })");
    expect(read("app/api/chase/approve/route.ts")).toContain("resend: async (org) => ((await resendAllowedFor(org)) ? resendFromEnv(process.env) : null)");
    expect(read("app/api/send-job/route.ts")).toContain("selectProvider(profile.organization_id, { resendAllowed: (o) => resendAllowedFor(o) })");
    expect(read("app/api/email/send/route.ts")).toContain("resendAllowed: (org) => resendAllowedFor(org)");
    expect(read("app/api/email/approve/route.ts")).toContain("selectProvider(org, { resendAllowed: (o) => resendAllowed(o) })");
    expect(read("app/api/email/approve/route.ts")).toContain("(await resendAllowed(org)) ? resendFromEnv(process.env) : null");
    expect(read("app/api/email/provider-options/route.ts")).toContain("await resendAllowedFor(auth.profile.organization_id)");
  });
  it("the only other callers of selectProvider or resendFromEnv are the platform's own mail, named here so a new one is a decision", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const full = path.join(dir, name); if (statSync(full).isDirectory()) walk(full); else if (/\.tsx?$/.test(name)) files.push(full.replace(/\\/g, "/")); } };
    walk("app"); walk("lib");
    const callers = files.filter((f) => /\b(selectProvider|resendFromEnv|platformSender)\(/.test(read(f)) && !f.endsWith("lib/email/send-company-email.ts")).sort();
    expect(callers).toEqual([
      "app/api/chase/approve/route.ts", "app/api/email/approve/route.ts", "app/api/email/provider-options/route.ts", "app/api/send-job/route.ts", // gated, above
      "lib/email/provider-status.ts",               // the gate itself
      "lib/email/resend-test-send.ts",              // an admin's test message to themselves, Resend only
      "lib/integrations/accountant-invite-mail.ts", // the platform's own invite to an accountant
      "lib/integrations/invite-mail.ts",            // Xero connect invite and code, from the company's mail when it has one
      "lib/portal/mail.ts",                         // the customer portal's sign-in mail, the platform's Resend by design
    ]);
  });
});
