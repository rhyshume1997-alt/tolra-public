// Boundary: customer complaints and returns (Track F addendum m) in the app: lib/complaints, the send route's "complaint" kind, the complaint
// parent of document attachments, and source pins on the page (switch, explicit Send click, Raise NCR asks first). Runs no database.
// Must not be loosened to get a change through.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  COMPLAINTS_ON_MARKER, EMPTY_DRAFT, SETTABLE_STATUSES, canReopenComplaints, canSwitchComplaints, canUseComplaints, nextComplaintsHiddenNav, closeNoteProblem, complaintProblem, complaintReplyEmail,
  complaintReplyRequest, complaintsEnabled, createComplaintArgs, detailsOf, draftFromInboxEmail, newRequestId, parseQty, raiseNcrBlocker,
  updateComplaintArgs, type Complaint,
} from "@/lib/complaints/complaints";
import {
  addComplaint, addMissingLinks, closeComplaint, complaintErrorText, loadInboxChoices, mergeLinkOptions, reopenComplaint, setComplaintStatus,
  updateComplaint, type LinkOptions,
} from "@/lib/complaints/store";
import { attachmentPath } from "@/lib/document-attachments";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const code = (text: string) => text.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

describe("the switch and who may use it", () => {
  it("is off by default and on only with the marker p198 checks in SQL", () => {
    expect(COMPLAINTS_ON_MARKER).toBe("complaints:on");
    expect(read("supabase/proposals/p198_complaints.sql")).toContain(`'${COMPLAINTS_ON_MARKER}' = ANY (s.hidden_nav)`);
    expect(complaintsEnabled(null)).toBe(false);
    expect(complaintsEnabled([])).toBe(false);
    expect(complaintsEnabled(["complaints"])).toBe(false);
    expect(complaintsEnabled(["reports:on", "complaints:on"])).toBe(true);
  });

  it("admin and office only; only an admin reopens", () => {
    expect(canUseComplaints("admin")).toBe(true);
    expect(canUseComplaints("office")).toBe(true);
    for (const role of ["workshop", "viewer", "", null, undefined, "owner"]) expect(canUseComplaints(role)).toBe(false);
    expect(canReopenComplaints("admin")).toBe(true);
    for (const role of ["office", "workshop", "viewer", null]) expect(canReopenComplaints(role)).toBe(false);
  });

  it("an admin switches it on or off in Settings; nothing else touches the marker", () => {
    expect(canSwitchComplaints("admin")).toBe(true);
    for (const role of ["office", "workshop", "viewer", null]) expect(canSwitchComplaints(role)).toBe(false);
    expect(nextComplaintsHiddenNav(["reports:on", "sales"], true)).toEqual(["reports:on", "sales", "complaints:on"]);
    expect(nextComplaintsHiddenNav(["complaints:on", "reports:on"], true)).toEqual(["reports:on", "complaints:on"]);
    expect(nextComplaintsHiddenNav(["reports:on", "complaints:on", "sales"], false)).toEqual(["reports:on", "sales"]);
    const card = read("components/complaints/complaints-card.tsx");
    expect(card).toContain("if (!canSwitchComplaints(activeRole)) return null;");
    expect(card).toContain("saveOrgSettings({ hiddenNav: nextComplaintsHiddenNav(getOrgSettingsSnapshot().hiddenNav, next) })");
    expect(code(card)).not.toMatch(/from\("complaints"\)|\.rpc\(/);
    expect(read("app/(dashboard)/settings/page.tsx")).toContain("<ComplaintsCard />");
    // Switched on nowhere else: only the card's click writes the marker.
    for (const file of ["components/complaints/complaints-view.tsx", "components/complaints/complaint-form.tsx", "lib/complaints/store.ts"]) {
      expect(code(read(file)), file).not.toContain("saveOrgSettings");
    }
  });

  it("the page and the Customers link read the confirmed company switch, and the view reads nothing while it is off", () => {
    const view = read("components/complaints/complaints-view.tsx");
    expect(view).toContain("useCompanyUiSwitch(COMPLAINTS_ON_MARKER)");
    expect(view).toContain('<RoleGate allowed={["admin", "office"]}>');
    expect(view).toContain("if (!on || !available || !supabase) return;");
    expect(view.indexOf("if (!on) return <p")).toBeGreaterThan(-1);
    const link = read("components/complaints/complaints-link.tsx");
    expect(link).toContain("useCompanyUiSwitch(COMPLAINTS_ON_MARKER)");
    expect(link).toContain("if (!on) return null;");
  });
});

describe("a complaint's fields", () => {
  it("needs a description; a customer e-mail must look like one; the quantity is 0 or more", () => {
    expect(complaintProblem({ ...EMPTY_DRAFT, description: "  " })).toMatch(/Describe/);
    expect(complaintProblem({ ...EMPTY_DRAFT, description: "x".repeat(4001) })).toMatch(/4000/);
    expect(complaintProblem({ ...EMPTY_DRAFT, description: "Short parts", customerEmail: "not an email" })).toMatch(/isn't valid/);
    expect(complaintProblem({ ...EMPTY_DRAFT, description: "Short parts", customerEmail: "a@b.example" })).toBeNull();
    for (const qty of ["-1", "abc", "1.2345", "1000001"]) expect(complaintProblem({ ...EMPTY_DRAFT, description: "x", qty }), qty).toMatch(/quantity/);
    expect(parseQty("")).toBeNull();
    expect(parseQty(" 0 ")).toBe(0);
    expect(parseQty("12.5")).toBe(12.5);
  });

  it("create_complaint's arguments: trimmed and lower-cased, Track F's fields, the inbox e-mail's uuid and the form's request id", () => {
    expect(createComplaintArgs({ ...EMPTY_DRAFT, description: "  Short parts ", customerEmail: " A@B.Example ", jobId: "", deliveryNoteId: "dn-1", qty: "3", returnWanted: true, inboundEmailId: "e-1" }, "req-1")).toEqual({
      p_kind: "complaint", p_description: "Short parts", p_customer_email: "a@b.example", p_customer: null, p_job: null, p_invoice: null,
      p_delivery_note: "dn-1", p_qty: 3, p_return_wanted: true, p_inbound_email: "e-1", p_request_id: "req-1",
    });
    expect(updateComplaintArgs("c-1", { customerId: "cu", jobId: null, invoiceId: null, deliveryNoteId: "dn", qty: "", returnWanted: false })).toEqual({
      p_complaint: "c-1", p_customer: "cu", p_job: null, p_invoice: null, p_delivery_note: "dn", p_qty: null, p_return_wanted: false,
    });
    const row = { customer_id: "cu", job_id: "j", invoice_id: null, delivery_note_id: "dn", qty_affected: "3.000", return_wanted: true } as unknown as Complaint;
    expect(detailsOf(row)).toEqual({ customerId: "cu", jobId: "j", invoiceId: null, deliveryNoteId: "dn", qty: "3", returnWanted: true });
    expect(newRequestId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("closing needs a note; the status list leaves closing to its own step", () => {
    expect(closeNoteProblem(" ok ")).toMatch(/3 to 1000/);
    expect(closeNoteProblem("x".repeat(1001))).toMatch(/3 to 1000/);
    expect(closeNoteProblem("Credit note raised")).toBeNull();
    expect(SETTABLE_STATUSES.map((s) => s.value)).toEqual(["open", "investigating", "resolved"]);
  });

  it("Raise NCR needs a job, an open complaint, and runs once", () => {
    expect(raiseNcrBlocker({ job_id: null, ncr_problem_id: null, status: "open" })).toMatch(/job first/);
    expect(raiseNcrBlocker({ job_id: "j", ncr_problem_id: "p", status: "investigating" })).toMatch(/already been raised/);
    expect(raiseNcrBlocker({ job_id: "j", ncr_problem_id: null, status: "closed" })).toMatch(/closed/);
    expect(raiseNcrBlocker({ job_id: "j", ncr_problem_id: null, status: "open" })).toBeNull();
  });

  it("a refusal in words: switch off, no database yet, p198's hints, another company's record", () => {
    expect(complaintErrorText({ code: "42501", hint: "switch_off" })).toMatch(/switched off/);
    expect(complaintErrorText({ code: "42P01", message: "relation does not exist" })).toMatch(/database update/);
    expect(complaintErrorText({ code: "23505" })).toMatch(/already been made from this e-mail/);
    expect(complaintErrorText({ code: "23514", message: "cross-organisation reference rejected" })).toMatch(/another company/);
    expect(complaintErrorText({ code: "22023", hint: "bad_delivery_note" })).toMatch(/delivery note wasn't found/);
    expect(complaintErrorText({ code: "22023", hint: "bad_email" })).toMatch(/inbox e-mail wasn't found/);
    expect(complaintErrorText({ code: "22023", hint: "bad_qty" })).toMatch(/quantity/);
    expect(complaintErrorText({ code: "22023", hint: "request_reused" })).toMatch(/already saved/);
    expect(complaintErrorText({ code: "55000", hint: "wrong_state" })).toMatch(/closed/);
    expect(complaintErrorText({ code: "42501", hint: "admin_only" })).toMatch(/Only an admin/);
    expect(complaintErrorText({ code: "22023", hint: "needs_job" })).toMatch(/job first/);
  });
});

describe("every write is one of p198's RPCs", () => {
  const recorder = (data: unknown = null) => {
    const calls: Array<[string, unknown]> = [];
    const db = { from: () => { throw new Error("no table writes"); }, rpc: async (name: string, args: unknown) => { calls.push([name, args]); return { data, error: null }; } };
    return { calls, db: db as never };
  };

  it("create, status, details, close and reopen call their RPCs with the request id", async () => {
    const create = recorder({ complaint_id: "c-9", repeat: true });
    expect(await addComplaint(create.db, { ...EMPTY_DRAFT, description: "Bent" }, "req-7")).toEqual({ id: "c-9", repeat: true });
    expect(create.calls[0]).toEqual(["create_complaint", expect.objectContaining({ p_description: "Bent", p_request_id: "req-7" })]);
    const rest = recorder();
    await setComplaintStatus(rest.db, "c-1", "resolved");
    await updateComplaint(rest.db, "c-1", { customerId: null, jobId: "j", invoiceId: null, deliveryNoteId: null, qty: "2", returnWanted: true });
    await closeComplaint(rest.db, "c-1", "  Replaced  ");
    await reopenComplaint(rest.db, "c-1");
    expect(rest.calls.map(([name]) => name)).toEqual(["set_complaint_status", "update_complaint", "close_complaint", "reopen_complaint"]);
    expect(rest.calls[2][1]).toEqual({ p_complaint: "c-1", p_note: "Replaced" });
    await expect(closeComplaint(rest.db, "c-1", "x")).rejects.toThrow(/3 to 1000/);
    await expect(updateComplaint(rest.db, "c-1", { customerId: null, jobId: null, invoiceId: null, deliveryNoteId: null, qty: "-2", returnWanted: false })).rejects.toThrow(/quantity/);
  });

  it("the store never writes the complaints table directly", () => {
    const store = code(read("lib/complaints/store.ts"));
    expect(store).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    for (const rpc of ["create_complaint", "set_complaint_status", "update_complaint", "close_complaint", "reopen_complaint", "raise_complaint_ncr"]) {
      expect(store, rpc).toContain(`db.rpc("${rpc}"`);
    }
  });

  it("the form keeps one request id per opened form; only an admin sees Reopen; closing asks for a note", () => {
    const form = read("components/complaints/complaint-form.tsx");
    expect(form).toContain("requestKey.current = newRequestId(); }, [draft]);");
    expect(form).toContain("onSaved(await addComplaint(supabase, form, requestKey.current));");
    const view = read("components/complaints/complaints-view.tsx");
    expect(view).toContain("canReopen={canReopenComplaints(activeRole)}");
    expect(view).toContain("{canReopen ? <Button");
    expect(view).toContain("onClose={() => setClosing(true)}");
    expect(view).toContain("closeComplaint(supabase!, selected.id, note)");
  });
});

describe("Draft reply", () => {
  it("acknowledges and promises nothing: no amount, price, credit or refund", () => {
    const email = complaintReplyEmail({ kind: "return" }, { customerName: "Acme", jobNo: "J-1042", companyName: "Tolra Test Ltd" });
    expect(email.subject).toBe("Your return about job J-1042");
    expect(email.body).toContain("Hello Acme,");
    expect(email.body).toContain("Tolra Test Ltd");
    expect(email.body).not.toMatch(/£|\bprice|\bcredit|\brefund|\bdiscount/i);
  });

  it("opens the send box as kind complaint with the text filled in and the complaint's own e-mail first", () => {
    const request = complaintReplyRequest({ id: "c1", kind: "complaint", customer_email: "buyer@acme.example" }, { companyName: "T", customerEmail: "other@acme.example" });
    expect(request).toMatchObject({ kind: "complaint", recordId: "c1", to: "buyer@acme.example" });
    expect(request.initial?.subject).toBe("Your complaint");
    expect(request.pdf).toBeUndefined();
    expect(complaintReplyRequest({ id: "c1", kind: "complaint", customer_email: null }, { companyName: "T", customerEmail: "other@acme.example" }).to).toBe("other@acme.example");
  });

  it("nothing in the complaints UI sends: the only sender is the send box's own Send click", () => {
    for (const file of ["components/complaints/complaints-view.tsx", "components/complaints/complaint-form.tsx", "lib/complaints/complaints.ts", "lib/complaints/store.ts"]) {
      const text = code(read(file));
      expect(text, file).not.toMatch(/fetch\(|\/api\/email\/send|sendCompanyEmail|\/api\/mail\//);
    }
    const view = read("components/complaints/complaints-view.tsx");
    expect(view).toContain("<SendEmailDialog request={reply} onClose={() => setReply(null)} />");
    expect(view).toMatch(/function draftReply\(complaint: Complaint\) \{\n\s+setReply\(complaintReplyRequest\(/);
  });

  it("the send route takes kind complaint: the complaint's own row, its customer on file, no PDF", () => {
    const route = read("app/api/email/send/route.ts");
    expect(route).toContain('kind: z.enum(["quote", "invoice", "purchase_order", "delivery_note", "credit_note", "sales_order", "complaint"]),');
    expect(route).toContain('complaint: { table: "complaints", columns: "id, organization_id, customer_id, customer_email", party: "customer", numbers: [] },');
    expect(read("lib/email/send-company-email.ts")).toMatch(/export type CompanyEmailKind = [^;]*\| "complaint";/);
  });
});

describe("Raise NCR asks first", () => {
  it("the button only opens the confirmation; the confirmation runs p198's raise_complaint_ncr with one key per complaint", () => {
    const view = read("components/complaints/complaints-view.tsx");
    expect(view).toContain("onRaiseNcr={() => setConfirmNcr(true)}");
    expect(view).toContain("onConfirm={() => selected && raiseNcr(selected)}");
    expect(code(view).match(/raiseComplaintNcr\(/g)).toHaveLength(1);
    expect(view).toContain("ncrKeys.current.get(complaint.id) ?? newRequestId()");
    expect(read("lib/complaints/store.ts")).toContain('db.rpc("raise_complaint_ncr", { p_complaint: id, p_request_id: requestId })');
  });
});

describe("New complaint from this email", () => {
  it("fills a draft from the inbox e-mail, linked to it by the e-mail's uuid, for the person to check", () => {
    const draft = draftFromInboxEmail({ id: "e1", from_address: " Buyer@Acme.Example ", subject: "RMA for order 55", body_text: "Two parts bent." }, "cust-1");
    expect(draft).toEqual({
      kind: "return", description: "RMA for order 55\n\nTwo parts bent.", customerEmail: "buyer@acme.example", customerId: "cust-1", jobId: null, invoiceId: null,
      deliveryNoteId: null, qty: "", returnWanted: true, inboundEmailId: "e1",
    });
    expect(read("components/complaints/complaints-view.tsx")).toContain("rows?.find((c) => c.inbound_email_id === fromEmailId)");
    expect(draftFromInboxEmail({ id: "e2", from_address: "nobody", subject: "Wrong finish", body_text: null }).kind).toBe("complaint");
    expect(draftFromInboxEmail({ id: "e2", from_address: "nobody", subject: "Wrong finish", body_text: null }).customerEmail).toBe("");
  });

  it("lists Track A's complaint-labelled e-mails first, and works before p184 adds the label", async () => {
    const rows = [
      { id: "1", from_address: "a@x.example", subject: "RFQ", body_text: "", kind: "rfq" },
      { id: "2", from_address: "b@x.example", subject: "Wrong size", body_text: "", kind: "complaint" },
      { id: "3", from_address: "c@x.example", subject: "Hello", body_text: "", kind: "made-up" },
    ];
    const calls: string[] = [];
    const db = (withKind: boolean) => ({
      from: () => ({
        select: (columns: string) => {
          calls.push(columns);
          const missing = columns.includes("kind") && !withKind;
          const result = missing ? { data: null, error: { code: "42703", message: "column inbound_emails.kind does not exist" } }
            : { data: withKind ? rows : rows.map((row) => ({ id: row.id, from_address: row.from_address, subject: row.subject, body_text: row.body_text })), error: null };
          return { order: () => ({ limit: async () => result }) };
        },
      }),
      rpc: async () => ({ data: null, error: null }),
    });
    const labelled = await loadInboxChoices(db(true) as never);
    expect(labelled.map((r) => [r.id, r.kind])).toEqual([["2", "complaint"], ["1", "rfq"], ["3", null]]);
    calls.length = 0;
    const plain = await loadInboxChoices(db(false) as never);
    expect(plain.map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(calls).toHaveLength(2);
  });

  it("the inbox's link opens the form for that e-mail: /customers/complaints?email=<id>", () => {
    expect(read("app/(dashboard)/customers/complaints/page.tsx")).toContain('fromEmailId={useSearchParams().get("email")}');
    const form = read("components/complaints/complaint-form.tsx");
    expect(form).toContain(">New complaint from this email</Button>");
    expect(form).toContain("INBOX_KIND_LABELS[email.kind]");
  });
});

describe("complaint files go through the existing document attachments", () => {
  it("are stored in the complaint's own folder (p198's CHECK), and kept once the complaint is closed", () => {
    expect(attachmentPath("org-1", { kind: "complaint", id: "c-1" }, "photo.jpg", 5)).toBe("org-1/complaints/c-1/5-photo.jpg");
    const view = read("components/complaints/complaints-view.tsx");
    expect(view).toContain('<DocumentAttachments parent={{ kind: "complaint", id: complaint.id }} canRemove');
    expect(view).toContain('removeBlockedReason={closed ? "This complaint is closed, so its files are kept. An admin can reopen it." : null} />');
  });
});

describe("a link older than the lists' first 200 still shows by name", () => {
  const options: LinkOptions = { customers: [{ id: "cu1", name: "Acme", email: null }], jobs: [{ id: "j1", job_no: "J-1", customer: "Acme" }], invoices: [], deliveryNotes: [] };
  const complaint = (over: Record<string, unknown>) => ({ customer_id: null, job_id: null, invoice_id: null, delivery_note_id: null, ...over }) as unknown as Complaint;

  it("reads only the missing ids, once each, and merges them into the current lists", async () => {
    const asked: Array<[string, string[]]> = [];
    const db = {
      rpc: async () => ({ data: null, error: null }),
      from: (table: string) => ({ select: () => ({ in: async (_c: string, ids: string[]) => {
        asked.push([table, ids]);
        return { data: table === "jobs" ? ids.map((id) => ({ id, job_no: "J-OLD", customer: "Acme" })) : [], error: null };
      } }) }),
    };
    const tried = new Set<string>();
    const rows = [complaint({ job_id: "j1", customer_id: "cu1" }), complaint({ job_id: "j-old", invoice_id: "i-gone" }), complaint({ job_id: "j-old" })];
    const extra = await addMissingLinks(db as never, options, rows, tried);
    expect(asked).toEqual([["jobs", ["j-old"]], ["invoices", ["i-gone"]]]);
    expect(extra).toEqual({ jobs: [{ id: "j-old", job_no: "J-OLD", customer: "Acme" }] });
    expect(mergeLinkOptions(options, extra!).jobs.map((j) => j.id)).toEqual(["j1", "j-old"]);
    expect(mergeLinkOptions(mergeLinkOptions(options, extra!), extra!).jobs).toHaveLength(2);
    asked.length = 0;
    expect(await addMissingLinks(db as never, options, rows, tried)).toBeNull();
    expect(asked).toEqual([]);
  });

  it("the view asks only after the lists have loaded, and merges into the current lists", () => {
    const view = read("components/complaints/complaints-view.tsx");
    expect(view).toContain("if (!optionsLoaded || !rows?.length || !supabase) return;");
    expect(view).toContain("setOptions((current) => mergeLinkOptions(current, extra))");
  });
});
