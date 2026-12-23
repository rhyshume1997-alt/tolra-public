// Settings audit fix D4: reads of public.email_templates always filter by company (never RLS alone), incl. document-send.
import { describe, expect, it, vi } from "vitest";

import { FakeDb } from "../support/fake-db";

vi.mock("@/lib/supabase", () => ({ supabase: null }));

import { loadTemplateOverride, loadTemplateOverrides, sessionOrganizationId } from "@/lib/email/templates/store";

const A = "org-a";
const B = "org-b";
const rows = () => [
  { organization_id: A, key: "invoice", subject: "A subject", body: "A body", updated_at: "2026-01-01T00:00:00Z" },
  { organization_id: B, key: "invoice", subject: "B subject", body: "B body", updated_at: "2026-01-02T00:00:00Z" },
  { organization_id: B, key: "quote", subject: "B quote", body: "B quote body", updated_at: null },
];
/** A service-style client: no row level security, so only the explicit company filter keeps companies apart. */
function client(session: string | null) {
  const db = new FakeDb({ email_templates: rows() });
  return Object.assign(db, { rpc: async (name: string) => (name === "current_user_organization_id" && session ? { data: session, error: null } : { data: null, error: { message: "no" } }) }) as never;
}

describe("loadTemplateOverride filters by company", () => {
  it("returns the company's own text, never another company's", async () => {
    expect(await loadTemplateOverride(client(null), "invoice", A)).toEqual({ subject: "A subject", body: "A body" });
    expect(await loadTemplateOverride(client(null), "invoice", B)).toEqual({ subject: "B subject", body: "B body" });
  });
  it("a company with no row gets null even though another company has one for that key", async () => {
    expect(await loadTemplateOverride(client(null), "quote", A)).toBeNull();
  });
  it("without an id it uses the session company; with none known it reads nothing", async () => {
    expect(await sessionOrganizationId(client(A))).toBe(A);
    expect(await loadTemplateOverride(client(A), "invoice")).toEqual({ subject: "A subject", body: "A body" });
    expect(await loadTemplateOverride(client(A), "quote")).toBeNull();
    expect(await loadTemplateOverride(client(null), "invoice")).toBeNull();
  });
  it("loadTemplateOverrides lists only the company's rows", async () => {
    const a = await loadTemplateOverrides(client(null), A);
    expect(a).toMatchObject({ status: "ok" });
    expect(Object.keys((a as { overrides: object }).overrides)).toEqual(["invoice"]);
    const b = await loadTemplateOverrides(client(A));
    expect(Object.keys((b as { overrides: object }).overrides)).toEqual(["invoice"]);
    expect(await loadTemplateOverrides(client(null))).toMatchObject({ status: "error" });
  });
});

describe("document-send passes the company id to the template read", () => {
  it("openDocumentSend hands input.organizationId to loadTemplateOverride", async () => {
    vi.resetModules();
    const load = vi.fn(async () => null);
    vi.doMock("@/lib/email/templates/store", () => ({ loadTemplateOverride: load }));
    vi.doMock("@/lib/email/provider-connected", () => ({ emailProviderAnswer: async () => ({ connected: false }), sendPath: () => "mail_app" }));
    vi.doMock("sonner", () => ({ toast: { info: () => undefined } }));
    vi.doMock("@/lib/supabase", () => ({ supabase: { marker: 1 } }));
    const { openDocumentSend } = await import("@/lib/email/document-send");
    await openDocumentSend({
      request: { templateKey: "invoice", vars: { document_number: "I-1", company_name: "A" } } as never,
      oneClick: false, demo: false, mailApp: async () => undefined, openBox: () => undefined, closeBox: () => undefined, organizationId: A,
    });
    expect(load).toHaveBeenCalledWith({ marker: 1 }, "invoice", A);
  });
});
