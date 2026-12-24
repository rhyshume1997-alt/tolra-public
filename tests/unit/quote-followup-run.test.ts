// The quote follow-up pass on synthetic data (the same six quotes seeded on JNR scratch): drafts only, one per quote, never for
// accepted / rejected / expired / undelivered / replied quotes, and nothing is sent.
import { describe, expect, it } from "vitest";

import { followupFacts, runQuoteFollowups, type FollowupDraftArgs } from "@/lib/email/quote-followup/run";
import { FakeDb } from "../support/fake-db";

const ORG = "org-a";
const q = (id: string, ref: string, status: string, extra: Record<string, unknown> = {}) => ({ id, organization_id: ORG, quote_ref: ref, customer: "ZZ Chase Test A Ltd", total_value: 100, status, valid_until: "2027-01-31", sent_at: "2026-11-30T10:00:00Z", ...extra });

function setup() {
  const drafted: FollowupDraftArgs[] = [];
  const db = new FakeDb({
    quotes: [q("1", "QUO-9101", "sent"), q("2", "QUO-9102", "accepted"), q("3", "QUO-9103", "rejected"), q("4", "QUO-9104", "sent", { valid_until: "2026-12-05" }), q("5", "QUO-9105", "sent"), q("6", "QUO-9106", "sent"), q("7", "QUO-OTHER", "sent", { organization_id: "org-b" })],
    // Each went in an e-mail of its own. (Without its own, QUO-9101 can't be told from one that went in QUO-9105's e-mail, and is held back: below.)
    email_history: [
      { organization_id: ORG, related_to_type: "quote", related_to_id: "1", status: "sent_via_system", delivery_status: null, drafted_at: "2026-11-30T10:00:00Z", subject: "Quote QUO-9101 from JNR" },
      { organization_id: ORG, related_to_type: "quote", related_to_id: "5", status: "sent_via_system", delivery_status: "not_delivered", drafted_at: "2026-11-30T10:00:00Z" },
    ],
    inbound_emails: [{ organization_id: ORG, linked_quote_id: "6", received_at: "2026-12-03T09:00:00Z", kind: "reply" }],
    inbound_email_record_links: [],
    quote_followup_sends: [],
    customers: [{ organization_id: ORG, name: "ZZ Chase Test A Ltd", email: "rhyshume1997@gmail.com", contact_name: null }],
    organizations: [{ id: ORG, name: "JNR" }], organization_settings: [{ organization_id: ORG, company_profile: { name: "JNR" } }], email_templates: [],
  });
  const createDraft = async (_a: unknown, args: FollowupDraftArgs) => {
    if (db.rows("quote_followup_sends").some((r) => r.quote_id === args.quoteId)) return { created: false as const, reason: "already_drafted" };
    drafted.push(args);
    db.rows("quote_followup_sends").push({ organization_id: ORG, quote_id: args.quoteId });
    return { created: true as const, history_id: `h-${args.quoteId}` };
  };
  return { db, drafted, createDraft };
}

describe("quote follow-up pass", () => {
  it("drafts only QUO-9101 (sent 9 days ago, no reply, delivered, valid), to the customer's address, and sends nothing", async () => {
    const { db, drafted, createDraft } = setup();
    const out = await runQuoteFollowups(db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft });
    expect(out).toMatchObject({ sent: 0, drafted: 1, failed: 0, error: null });
    expect(drafted).toHaveLength(1);
    expect(drafted[0]).toMatchObject({ quoteId: "1", to: "rhyshume1997@gmail.com", userId: null });
    expect(drafted[0].subject).toBe("Following up on quote QUO-9101 from JNR");
    expect(drafted[0].body).toContain("£100.00");
    expect(out.reasons).toEqual({ expired: 1, undelivered: 1, replied: 1 }); // accepted and rejected quotes are never even read
  });
  it("a manual record link (p186) to the quote counts as a reply; an automatic reply or system mail does not", async () => {
    const a = setup();
    a.db.rows("inbound_emails").push({ id: "e-link", organization_id: ORG, linked_quote_id: null, received_at: "2026-12-04T09:00:00Z", kind: "reply" });
    a.db.rows("inbound_email_record_links").push({ organization_id: ORG, inbound_email_id: "e-link", record_type: "quote", record_id: "1", link_status: "manual" });
    const out = await runQuoteFollowups(a.db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft: a.createDraft });
    expect(out.drafted).toBe(0); // QUO-9101 now has a genuine linked reply too
    const b = setup();
    b.db.rows("inbound_emails").push({ id: "e-auto", organization_id: ORG, linked_quote_id: "1", received_at: "2026-12-04T09:00:00Z", kind: "auto_reply" }, { id: "e-sys", organization_id: ORG, linked_quote_id: "1", received_at: "2026-12-04T10:00:00Z", kind: "system" });
    const out2 = await runQuoteFollowups(b.db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft: b.createDraft });
    expect(out2.drafted).toBe(1); // out-of-office and system mail do not stop the follow-up
    const c = setup();
    c.db.rows("inbound_emails").push({ id: "e-sug", organization_id: ORG, linked_quote_id: null, received_at: "2026-12-04T09:00:00Z", kind: "reply" });
    c.db.rows("inbound_email_record_links").push({ organization_id: ORG, inbound_email_id: "e-sug", record_type: "quote", record_id: "1", link_status: "suggested" });
    expect((await runQuoteFollowups(c.db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft: c.createDraft })).drafted).toBe(1); // a suggestion is not a link
  });
  it("another company's link to the same ids does not count", async () => {
    const a = setup();
    a.db.rows("inbound_emails").push({ id: "e-other", organization_id: "org-b", linked_quote_id: "1", received_at: "2026-12-04T09:00:00Z", kind: "reply" });
    expect((await runQuoteFollowups(a.db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft: a.createDraft })).drafted).toBe(1);
  });
  it("a second run makes no duplicate", async () => {
    const { db, drafted, createDraft } = setup();
    await runQuoteFollowups(db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft });
    const again = await runQuoteFollowups(db as never, { organizationId: ORG, today: "2026-12-10", afterDays: 7 }, { createDraft });
    expect(again.drafted).toBe(0);
    expect(drafted).toHaveLength(1);
  });
  it("not yet due: a 10-day setting drafts nothing for a quote sent 9 days ago", async () => {
    const { db, createDraft } = setup();
    expect((await runQuoteFollowups(db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 10 }, { createDraft })).drafted).toBe(0);
  });
  it("before the database update is applied it drafts nothing and says so", async () => {
    const { db, createDraft } = setup();
    const missing = { from: (table: string) => table === "quote_followup_sends"
      ? { select: () => ({ eq: () => ({ in: () => ({ order: () => ({ range: async () => ({ data: null, error: { code: "PGRST205", message: "Could not find the table" } }) }) }) }) }) }
      : db.from(table) };
    const out = await runQuoteFollowups(missing as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft });
    expect(out).toMatchObject({ drafted: 0, error: "quote follow-up database update not applied", retryable: false });
  });
  it("reads EVERY linked e-mail, not the first page: a genuine reply after 1,500 automatic ones still stops the chase", async () => {
    const { db, drafted, createDraft } = setup();
    for (let n = 0; n < 1500; n++) db.rows("inbound_emails").push({ id: `auto-${n}`, organization_id: ORG, linked_quote_id: "1", received_at: "2026-12-02T09:00:00Z", kind: "auto_reply" });
    db.rows("inbound_emails").push({ id: "real", organization_id: ORG, linked_quote_id: "1", received_at: "2026-12-04T09:00:00Z", kind: "reply" });
    await runQuoteFollowups(db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft });
    expect(drafted.some((d) => d.quoteId === "1")).toBe(false);
  });
});

// Several quotes in one e-mail: its one history row is on the first quote, so what happened to it can't be followed to the others.
describe("a quote that went in another quote's e-mail", () => {
  const shared = (over: Record<string, unknown> = {}) => ({ id: "h-shared", organization_id: ORG, related_to_type: "quote", related_to_id: "1", status: "sent_via_system", delivery_status: "not_delivered", drafted_at: "2026-11-30T09:59:50Z", subject: "Quotes QUO-9101 and QUO-9108 from Example Works", body: "Please find attached 2 quotes", ...over });
  const run = async (mails: Record<string, unknown>[], extra: Record<string, unknown> = {}) => {
    const { db, drafted, createDraft } = setup();
    db.rows("quotes").push(q("8", "QUO-9108", "sent", extra));
    db.tables.email_history = mails;
    const out = await runQuoteFollowups(db as never, { organizationId: ORG, today: "2026-12-09", afterDays: 7 }, { createDraft });
    return { drafted: drafted.map((d) => d.quoteId), reasons: out.reasons };
  };

  it("is held back when the shared e-mail bounced, as the first quote is", async () => {
    const out = await run([shared()]);
    expect(out.drafted).not.toContain("1");
    expect(out.drafted).not.toContain("8");
    expect(out.reasons).toMatchObject({ undelivered: 1, sent_together: 2 }); // QUO-9105 went to the same customer then too, with no e-mail of its own
  });
  it("holds the first quote back too: the bounce or the answer may be linked to the other one, which may be decided by now", async () => {
    for (const mail of [shared({ delivery_status: null }), shared({ delivery_status: null, subject: "Our prices", body: "" })]) {
      for (const other of [{}, { status: "accepted" }]) {
        const out = await run([mail], other);
        expect(out.drafted, `${mail.subject} ${JSON.stringify(other)}`).not.toContain("1");
        expect(out.reasons.sent_together).toBeGreaterThan(0);
      }
    }
  });
  it("holds the first back at approval as well, where only that one quote is asked about", async () => {
    const { db } = setup();
    db.rows("quotes").push(q("8", "QUO-9108", "accepted"));
    db.tables.email_history = [shared({ delivery_status: null })];
    expect([...(await followupFacts(db as never, ORG, [{ id: "1", sent_at: "2026-11-30T10:00:00Z" }])).together]).toEqual(["1"]);
  });
  it("the first is followed up as before when each quote had its own e-mail, whatever followed it, and an older version's number isn't another quote", async () => {
    const mail = (id: string, ref: string, at = "2026-11-30T10:00:00Z") => shared({ id: `h-${id}-${at}`, related_to_id: id, delivery_status: null, drafted_at: at, subject: `Quote ${ref} from Example Works`, body: "" });
    const { db } = setup();
    db.tables.quotes = [q("1", "QUO-9101 v2", "sent"), q("0", "QUO-9101", "superseded", { sent_at: "2026-11-01T10:00:00Z" }), q("8", "QUO-9108", "sent")];
    db.tables.email_history = [mail("1", "QUO-9101 v2"), mail("8", "QUO-9108"), mail("8", "QUO-9108", "2026-12-08T10:00:00Z")];
    expect((await followupFacts(db as never, ORG, [{ id: "1", sent_at: "2026-11-30T10:00:00Z" }])).together.size).toBe(0);
  });
  it("is held back when the wording no longer names it", async () => {
    expect((await run([shared({ subject: "Our prices" })])).drafted).not.toContain("8");
  });
  it("is held back when it was sent again with others, whatever its own earlier e-mail says", async () => {
    const own = shared({ id: "h-own", related_to_id: "8", delivery_status: null, drafted_at: "2026-11-20T10:00:00Z", subject: "Quote QUO-9108" });
    expect((await run([own, shared()])).drafted).not.toContain("8");
  });
  it("one with its own latest e-mail, another customer's, or one sent at another time is followed up as before", async () => {
    const own = shared({ id: "h-own", related_to_id: "8", delivery_status: null, drafted_at: "2026-11-30T10:30:00Z", subject: "Quote QUO-9108" });
    expect((await run([shared(), own])).drafted).toContain("8");
    expect((await run([shared({ subject: "Quote QUO-9101" })], { customer: "Another Example Ltd" })).reasons.sent_together).toBe(1); // only QUO-9105
    expect((await run([shared({ subject: "Quote QUO-9101 and QUO-91080" })], { sent_at: "2026-11-25T10:00:00Z" })).drafted).toContain("8");
  });
});
