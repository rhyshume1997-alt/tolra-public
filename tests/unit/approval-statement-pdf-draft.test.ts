// @vitest-environment jsdom
/**
 * BOUNDARY (Needs Approval): a statement sent with its PDF and settled as not sent, on the live page app/(dashboard)/approval/page.tsx.
 * Inputs: the page with a stand-in database, with and without an e-mail provider. Outputs: proof that no button can send its text without the PDF,
 * that the person is told what to do instead, that Skip still works, and that every other draft keeps its buttons. No network, nothing sent.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ connected: false, related: "", updates: [] as unknown[] }));

vi.mock("@/lib/supabase", () => {
  const make = (columns: string) => {
    const query: Record<string, unknown> = {};
    for (const step of ["eq", "or", "in", "order", "limit", "select"]) query[step] = () => query;
    const drafts = [{ id: "s1", to_email: "accounts@acme.example", to_name: "Acme Ltd", subject: "Customer statement", body: "Hello Acme Ltd", related_to_type: "general", related_to_id: state.related, drafted_by: "u", drafted_at: "2026-12-01T00:00:00Z", skipped_until: null }];
    // An earlier send of it was refused as well, so "Send via Resend instead" would be offered.
    const data = columns.startsWith("id, to_email, to_name, subject, body") ? drafts : columns === "related_to_id" ? [{ related_to_id: state.related }] : [];
    query.then = (done: (reply: unknown) => unknown) => Promise.resolve({ data, error: null }).then(done);
    return query;
  };
  return { supabase: { rpc: async () => ({ data: [], error: null }), from: () => ({ select: make, update: (change: unknown) => { state.updates.push(change); return make(""); } }) } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/use-user", () => ({
  useUser: () => ({ profile: { organization_id: "alpha" }, user: { id: "user" }, activeRole: "admin", loading: false, hasAnyRole: (roles: string[]) => roles.includes("admin"), hasRole: (role: string) => role === "admin" }),
  useMaybeUser: () => ({ profile: { organization_id: "alpha" }, user: { id: "user" } }),
}));
vi.mock("@/lib/org-settings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/org-settings")>(),
  useOrgSettings: () => ({ loaded: true, localOnly: false, hiddenNav: [] }),
  useConfirmedCompanyNavigation: () => ({ organizationId: "alpha", userId: "user", hiddenNav: [] }),
}));

import Screen from "@/app/(dashboard)/approval/page";
import { clearApprovalCache } from "@/lib/approval-cache";
import { resetEmailProviderConnected } from "@/lib/email/provider-connected";
import { STATEMENT_PDF_PREFIX, STATEMENT_WITH_PDF_TEXT, isStatementWithPdf } from "@/lib/email/statement-pdf-draft";

const WAYS_OUT = ["Approve and send", "Copy to Clipboard", "Open in email app", "Mark as Sent Manually", "Send via Resend instead"];
let root: Root;
const buttons = () => [...document.querySelectorAll("button")].map((button) => button.textContent?.trim() ?? "");
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const click = async (label: string) => { await act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click(); }); await flush(); };
async function mount(connected: boolean, related: string) {
  Object.assign(state, { connected, related });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(createElement(Screen)); });
  await flush();
  await flush();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  state.updates = [];
  clearApprovalCache();
  resetEmailProviderConnected();
  window.confirm = () => true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, json: async () => (url.includes("provider-status") ? { connected: state.connected } : { resend: true, admin: true }) })));
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe.each([[false, "no provider"], [true, "a provider connected"]])("connected: %s (%s)", (connected) => {
  it("a statement that goes with its PDF: told to send it again from the customer, with no way to send only its text", async () => {
    await mount(connected, `${STATEMENT_PDF_PREFIX}c-acme:abc`);
    expect(document.querySelector('[data-testid="statement-pdf-draft"]')?.textContent).toBe(STATEMENT_WITH_PDF_TEXT);
    for (const label of WAYS_OUT) expect(buttons()).not.toContain(label);
    await click("Full preview");
    expect(document.body.textContent).toContain("Full Email Preview");
    for (const label of WAYS_OUT) expect(buttons()).not.toContain(label);
  });
  it("Skip still takes it off the list", async () => {
    await mount(connected, `${STATEMENT_PDF_PREFIX}c-acme:abc`);
    await click("Skip");
    expect(state.updates).toEqual([{ skipped_until: expect.any(String) }]);
    expect(document.body.textContent).not.toContain("accounts@acme.example");
  });
  it("an ordinary statement draft keeps its buttons", async () => {
    await mount(connected, "customer_statement:c-acme:abc");
    expect(document.querySelector('[data-testid="statement-pdf-draft"]')).toBeNull();
    for (const label of connected ? ["Approve and send", "Send via Resend instead"] : ["Copy to Clipboard", "Open in email app", "Mark as Sent Manually"]) expect(buttons()).toContain(label);
  });
});

it("only the statements sent with their PDF are held back", () => {
  expect(isStatementWithPdf("customer_statement_pdf:c:1")).toBe(true);
  for (const id of ["customer_statement:c:1", "x:customer_statement_pdf:", "", null, undefined]) expect(isStatementWithPdf(id)).toBe(false);
});
