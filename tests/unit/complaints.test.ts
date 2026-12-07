// Boundary: customer complaints and returns (Track F addendum m) in the app: lib/complaints, the send route's "complaint" kind, the complaint
// parent of document attachments, and source pins on the page (switch, explicit Send click, Raise NCR asks first). Runs no database.
// Must not be loosened to get a change through.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  COMPLAINTS_ON_MARKER, EMPTY_DRAFT, canUseComplaints, complaintProblem, complaintReplyEmail, complaintReplyRequest, complaintRow,
  complaintsEnabled, draftFromInboxEmail, raiseNcrBlocker,
} from "@/lib/complaints/complaints";
import { complaintErrorText, loadInboxChoices } from "@/lib/complaints/store";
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

  it("admin and office only", () => {
    expect(canUseComplaints("admin")).toBe(true);
    expect(canUseComplaints("office")).toBe(true);
    for (const role of ["workshop", "viewer", "", null, undefined, "owner"]) expect(canUseComplaints(role)).toBe(false);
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
  it("needs a description; a customer e-mail must look like one; the row is trimmed and lower-cased", () => {
    expect(complaintProblem({ ...EMPTY_DRAFT, description: "  " })).toMatch(/Describe/);
    expect(complaintProblem({ ...EMPTY_DRAFT, description: "x".repeat(4001) })).toMatch(/4000/);
    expect(complaintProblem({ ...EMPTY_DRAFT, description: "Short parts", customerEmail: "not an email" })).toMatch(/isn't valid/);
    expect(complaintProblem({ ...EMPTY_DRAFT, description: "Short parts", customerEmail: "a@b.example" })).toBeNull();
    expect(complaintRow({ ...EMPTY_DRAFT, description: "  Short parts ", customerEmail: " A@B.Example ", jobId: "" })).toEqual({
      kind: "complaint", description: "Short parts", customer_email: "a@b.example", customer_id: null, job_id: null, invoice_id: null, source_email_id: null,
    });
  });

  it("Raise NCR needs a job and runs once", () => {
    expect(raiseNcrBlocker({ job_id: null, ncr_problem_id: null })).toMatch(/job first/);
    expect(raiseNcrBlocker({ job_id: "j", ncr_problem_id: "p" })).toMatch(/already been raised/);
    expect(raiseNcrBlocker({ job_id: "j", ncr_problem_id: null })).toBeNull();
  });

  it("a refusal in words: switch off, no database yet, one complaint per e-mail, another company's record", () => {
    expect(complaintErrorText({ code: "42501", hint: "switch_off" })).toMatch(/switched off/);
    expect(complaintErrorText({ code: "42P01", message: "relation does not exist" })).toMatch(/database update/);
    expect(complaintErrorText({ code: "23505" })).toMatch(/already been made from this e-mail/);
    expect(complaintErrorText({ code: "23514", message: "cross-organisation reference rejected" })).toMatch(/another company/);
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
    expect(route).toContain('kind: z.enum(["quote", "invoice", "purchase_order", "delivery_note", "complaint"]),');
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
    expect(view).toContain("ncrKeys.current.get(complaint.id) ?? newKey()");
    expect(read("lib/complaints/store.ts")).toContain('db.rpc("raise_complaint_ncr", { p_complaint: id, p_request_id: requestId })');
  });
});

describe("New complaint from this email", () => {
  it("fills a draft from the inbox e-mail, linked to it, for the person to check", () => {
    const draft = draftFromInboxEmail({ id: "e1", from_address: " Buyer@Acme.Example ", subject: "RMA for order 55", body_text: "Two parts bent." }, "cust-1");
    expect(draft).toEqual({ kind: "return", description: "RMA for order 55\n\nTwo parts bent.", customerEmail: "buyer@acme.example", customerId: "cust-1", jobId: null, invoiceId: null, sourceEmailId: "e1" });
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
  it("are stored in the complaint's own folder (p198's CHECK)", () => {
    expect(attachmentPath("org-1", { kind: "complaint", id: "c-1" }, "photo.jpg", 5)).toBe("org-1/complaints/c-1/5-photo.jpg");
    expect(read("components/complaints/complaints-view.tsx")).toContain('<DocumentAttachments parent={{ kind: "complaint", id: complaint.id }} canRemove />');
  });
});
