/**
 * The reviewed multi-email queue (lib/email/bulk-send-queue): one party per e-mail, split when too many or too big, unsafe addresses left out by
 * default, and the send states: failure, retry with the same key, unclear answers, cancel, a double click. Mocks only: nothing is sent.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  type BulkSendAnswer, type BulkSendDeps, type BulkSendDocument, type BulkSendKind, type BulkSendParty, type QueuedDocument,
  BulkSendQueue, addressToSave, buildQueuePdfs, emailProblems, emailWarnings, invoiceLeftOut, mixedUp, onFileFor, planBulkEmails, queueSummary, sortOutDocuments, stopReason, validAddress, willSend,
} from "@/lib/email/bulk-send-queue";
import { cleanAddress } from "@/lib/email/send-company-email";

const MB = 1024 * 1024;
const doc = (n: number, partyName: string, over: Partial<QueuedDocument<string>> = {}, size = 10): QueuedDocument<string> => {
  const blob = new Blob([new Uint8Array(size)]);
  return { id: `id-${n}`, reference: `INV-${n}`, partyName, date: `2026-11-${String((n % 28) + 1).padStart(2, "0")}`, amount: 10.1, pdf: { filename: `invoice-INV-${n}.pdf`, build: async () => blob }, record: `INV-${n}`, blob, ...over };
};
const party = (name: string, email: string, id = name): BulkSendParty => ({ id, name, email });
const PARTIES = [party("Alpha Ltd", "pay@alpha.acme.example"), party("Beta Ltd", "pay@beta.acme.example"), party("Gamma Ltd", "pay@gamma.acme.example")];
const compose = (records: string[]) => ({ subject: `Invoices ${records.join(" ")}`, body: `Attached: ${records.join(", ")}` });
const plan = (documents: QueuedDocument<string>[], parties = PARTIES, mayHaveGone?: (ids: string[]) => boolean) => planBulkEmails({ kind: "invoice", documents, parties, compose, mayHaveGone });
const refs = (email: { documents: ReadonlyArray<{ reference: string }> }) => email.documents.map((entry) => entry.reference);

describe("one e-mail for each party", () => {
  it("groups by name whatever the capitals or end spaces, and never mixes two parties", () => {
    const emails = plan([doc(1, "Alpha Ltd"), doc(2, "Beta Ltd"), doc(3, " ALPHA LTD "), doc(4, "Alpha Ltd (North)")]);
    expect(emails.map((email) => [email.partyKey, refs(email)])).toEqual([["alpha ltd", ["INV-1", "INV-3"]], ["alpha ltd (north)", ["INV-4"]], ["beta ltd", ["INV-2"]]]);
    for (const email of emails) {
      expect(mixedUp(email)).toBe(false);
      expect(email.body).toBe(`Attached: ${refs(email).join(", ")}`);
    }
    expect(emails[0]).toMatchObject({ to: "pay@alpha.acme.example", total: 20.2, include: true, status: "review" });
  });

  it("an e-mail that somehow held another party's document is never sent", async () => {
    const emails = plan([doc(1, "Alpha Ltd")]);
    const { queue, send, recordSent } = make([{ ...emails[0], documents: [...emails[0].documents, doc(2, "Beta Ltd")] }]);
    await queue.start();
    expect(send).not.toHaveBeenCalled();
    expect(recordSent).not.toHaveBeenCalled();
    expect(queue.getSnapshot().emails[0].status).toBe("failed");
  });

  it("more than 20 invoices, or more than 3 MB, become numbered e-mails holding every document once", () => {
    const many = plan(Array.from({ length: 41 }, (_, index) => doc(index + 1, "Alpha Ltd")));
    expect(many.map((email) => email.documents.length)).toEqual([20, 20, 1]);
    expect(new Set(many.flatMap(refs)).size).toBe(41);
    expect(many.map((email) => email.subject.slice(-8))).toEqual(["(1 of 3)", "(2 of 3)", "(3 of 3)"]);
    const heavy = plan([1, 2, 3].map((n) => doc(n, "Alpha Ltd", {}, 1.4 * MB)));
    expect(heavy.map(refs)).toEqual([["INV-1", "INV-2"], ["INV-3"]]);
    expect(heavy.every((email) => email.bytes <= 3 * MB)).toBe(true);
  });

  it("a PDF too big on its own is a problem on its own e-mail and doesn't hold up the rest", () => {
    const [fits, big] = plan([doc(1, "Alpha Ltd", {}, 3 * MB + 1), doc(2, "Alpha Ltd")]);
    expect(refs(fits)).toEqual(["INV-2"]);
    expect(willSend(fits)).toBe(true);
    expect(fits.parts).toBe(1);
    expect(emailProblems(big)[0]).toMatch(/INV-1 is 3\.1 MB and one email can hold 3 MB/);
    expect(willSend({ ...big, include: true })).toBe(false);
  });

  it("credit notes go one document to an e-mail, as the server doesn't take several; the other kinds share, up to 20 and 3 MB", () => {
    const planOf = (kind: BulkSendKind, documents: QueuedDocument<string>[]) => planBulkEmails({ kind, documents, parties: PARTIES, compose }).map(refs);
    expect(planOf("credit_note", [doc(1, "Alpha Ltd"), doc(2, "Alpha Ltd")])).toHaveLength(2);
    for (const kind of ["quote", "delivery_note", "purchase_order", "sales_order"] as const) {
      expect(planOf(kind, [doc(1, "Alpha Ltd"), doc(2, "Beta Ltd"), doc(3, " ALPHA LTD ")])).toEqual([["INV-1", "INV-3"], ["INV-2"]]);
      expect(planOf(kind, Array.from({ length: 21 }, (_, index) => doc(index + 1, "Alpha Ltd"))).map((email) => email.length)).toEqual([20, 1]);
      expect(planOf(kind, [1, 2, 3].map((n) => doc(n, "Alpha Ltd", {}, 1.4 * MB)))).toEqual([["INV-1", "INV-2"], ["INV-3"]]);
    }
  });

  it("documents linked to a customer record are grouped by it: one name on two records is two e-mails, a renamed customer is one", () => {
    const parties = [party("Alpha Ltd", "one@acme.example", "1"), party("Alpha Ltd", "two@acme.example", "2")];
    const emails = planBulkEmails({ kind: "delivery_note", parties, compose, documents: [
      doc(1, "Alpha Ltd", { partyId: "1" }), doc(2, "Alpha Ltd", { partyId: "2" }), doc(3, "Alpha (old name)", { partyId: "1" }), doc(4, "Alpha Ltd"),
    ] });
    expect(Object.fromEntries(emails.map((email) => [refs(email).join("+"), email.to]))).toEqual({ "INV-1+INV-3": "one@acme.example", "INV-2": "two@acme.example", "INV-4": "" });
    expect(emails.some(mixedUp)).toBe(false);
    expect(mixedUp({ ...emails[0], documents: emails.flatMap((email) => email.documents) })).toBe(true);
  });

  it("an address held on the notes themselves is used only when every note in the e-mail holds the same one", () => {
    const own = (n: number, documentEmail: string | null) => doc(n, "Alpha Ltd", { documentEmail });
    expect(onFileFor([own(1, "site@acme.example"), own(2, "SITE@acme.example")], PARTIES).accepted).toEqual(["site@acme.example", "pay@alpha.acme.example"]);
    expect(onFileFor([own(1, "site@acme.example"), own(2, "other@acme.example")], PARTIES).accepted).toEqual(["pay@alpha.acme.example"]);
    expect(onFileFor([own(1, "site@acme.example"), own(2, null)], [])).toMatchObject({ state: "no_record", accepted: [] });
  });

  it("notes of one customer with different addresses of their own never share an e-mail; one without its own goes apart from them", () => {
    const own = (n: number, documentEmail: string | null) => doc(n, "Alpha Ltd", { documentEmail });
    const emails = planBulkEmails({ kind: "delivery_note", parties: PARTIES, compose, documents: [own(1, "north@acme.example"), own(2, "south@acme.example"), own(3, " North@ACME.example "), own(4, null), own(5, " ")] });
    expect(Object.fromEntries(emails.map((email) => [refs(email).join("+"), email.to]))).toEqual({ "INV-1+INV-3": "north@acme.example", "INV-2": "south@acme.example", "INV-4+INV-5": "pay@alpha.acme.example" });
    expect(new Set(emails.map((email) => email.id)).size).toBe(3);
    expect(new Set(emails.map((email) => email.partyKey)).size).toBe(1);
    expect(emails.some(mixedUp)).toBe(false);
    expect(mixedUp({ ...emails[0], documents: emails.flatMap((email) => email.documents) })).toBe(true);
  });

  it("a long subject still ends with its number and fits", () => {
    const emails = planBulkEmails({ kind: "credit_note", documents: [doc(1, "Alpha Ltd"), doc(2, "Alpha Ltd")], parties: PARTIES, compose: () => ({ subject: `${"x".repeat(250)}\r\nBcc: y`, body: "Hello" }) });
    expect(emails[0].subject).toHaveLength(200);
    expect(emails[0].subject).toMatch(/ \(1 of 2\)$/);
  });
});

describe("what is left out", () => {
  it("drafts, void ones, unsaved ones, nameless ones and a wrong file name, each with the reason; a repeat goes once", () => {
    const { ready, leftOut } = sortOutDocuments([
      doc(1, "Alpha Ltd"), doc(1, "Alpha Ltd"), doc(2, "Alpha Ltd", { leftOut: invoiceLeftOut("draft") }), doc(3, "Alpha Ltd", { leftOut: invoiceLeftOut("void") }),
      { ...doc(4, "Alpha Ltd"), id: undefined }, doc(5, " "), doc(6, "Alpha Ltd", { pdf: { filename: "invoice-INV-7.pdf", build: async () => new Blob() } }),
    ] as BulkSendDocument<string>[], "customer");
    expect(ready.map((entry) => entry.reference)).toEqual(["INV-1"]);
    expect(leftOut.map((entry) => [entry.reference, entry.reason])).toEqual([
      ["INV-2", "It is still a draft. Issue it first."], ["INV-3", "It is void, and a void invoice is never sent."], ["INV-4", "It hasn't been saved yet."],
      ["INV-5", "It has no customer name."], ["INV-6", "Its PDF's file name doesn't carry its own number."],
    ]);
    expect(invoiceLeftOut(null)).toMatch(/draft/);
    expect(invoiceLeftOut("issued")).toBeNull();
  });

  it("a PDF that can't be made leaves out only its own document", async () => {
    const broken = doc(2, "Beta Ltd", { pdf: { filename: "invoice-INV-2.pdf", build: async () => { throw new Error("No address"); } } });
    const { built, leftOut } = await buildQueuePdfs([doc(1, "Alpha Ltd"), broken], () => {}, () => true, (err) => (err as Error).message);
    expect(built.map((entry) => entry.reference)).toEqual(["INV-1"]);
    expect(leftOut).toEqual([{ reference: "INV-2", partyName: "Beta Ltd", reason: "Its PDF couldn't be made. No address" }]);
  });
});

describe("addresses follow the server's rules", () => {
  it("missing, invalid, ambiguous, unknown and differently spelled names are skipped by default and say why", () => {
    const cases: Array<[BulkSendParty[], string, RegExp]> = [
      [[party("Alpha Ltd", "")], "missing", /No email address on file/],
      [[party("Alpha Ltd", "a@acme.example; b@acme.example")], "invalid", /isn't one valid address/],
      [[party("Alpha Ltd", "a@acme.example", "1"), party("alpha ltd", "b@acme.example", "2")], "ambiguous", /More than one customer/],
      [[], "no_record", /no customer record/],
      [[party("ALPHA LTD", "a@acme.example")], "name_differs", /different capitals/],
    ];
    for (const [parties, state, words] of cases) {
      const [email] = plan([doc(1, "Alpha Ltd")], parties);
      const onFile = onFileFor(email.documents, parties);
      expect(onFile.state).toBe(state);
      expect(onFile.accepted).toEqual([]);
      expect(email.include, state).toBe(false);
      expect(emailWarnings(email, onFile, "customer")[0]).toMatch(words);
    }
    expect(plan([doc(1, "Alpha Ltd")], [party("Alpha Ltd", "a@acme.example", "1"), party("Alpha Ltd", "a@acme.example", "2")])[0].to).toBe("");
  });

  it("a document that holds the customer's id is looked up by it, and its own address counts", () => {
    const parties = [party("Alpha Ltd", "one@acme.example", "1"), party("Alpha Ltd", "two@acme.example", "2")];
    expect(onFileFor([doc(1, "Alpha Ltd", { partyId: "2" })], parties)).toMatchObject({ state: "ok", prefill: "two@acme.example" });
    expect(onFileFor([doc(1, "Alpha Ltd", { documentEmail: "Site@acme.example" })], [])).toMatchObject({ state: "ok", accepted: ["site@acme.example"] });
  });

  it("a typed address that isn't on file warns that it will be refused, and can be saved only when that would help", () => {
    const [email] = plan([doc(1, "Alpha Ltd")]);
    const onFile = onFileFor(email.documents, PARTIES);
    expect(emailWarnings(email, onFile, "customer")).toEqual([]);
    const typed = { ...email, to: "new@alpha.acme.example" };
    expect(emailWarnings(typed, onFile, "customer")[0]).toMatch(/isn't on file for Alpha Ltd.*will be refused/);
    expect(addressToSave(typed, onFile)).toBe("new@alpha.acme.example");
    expect(addressToSave({ ...email, to: "a@acme.example, b@acme.example" }, onFile)).toBeNull();
    const twice = [party("Alpha Ltd", "", "1"), party("Alpha Ltd", "", "2")];
    expect(addressToSave(typed, onFileFor(email.documents, twice))).toBeNull();
  });

  it("an address is valid here exactly when the server's own check takes it", () => {
    for (const address of ["a@acme.example", "a@acme", "a b@acme.example", "<a@acme.example>", "a@@acme.example", "", `${"a".repeat(250)}@acme.example`]) expect(validAddress(address), address).toBe(cleanAddress(address) !== null);
  });

  it("no recipient, a bad one, too many or no subject stop an e-mail even when it is ticked", () => {
    const [email] = plan([doc(1, "Alpha Ltd")]);
    for (const change of [{ to: " " }, { to: "nobody" }, { to: Array.from({ length: 6 }, (_, n) => `a${n}@acme.example`).join(",") }, { subject: "  " }]) expect(willSend({ ...email, ...change, include: true })).toBe(false);
  });
});

function make(emails = plan([doc(1, "Alpha Ltd"), doc(2, "Beta Ltd"), doc(3, "Gamma Ltd")]), over: Partial<BulkSendDeps<string>> = {}) {
  let keys = 0;
  const send = vi.fn<BulkSendDeps<string>["send"]>(async () => ({ status: "sent", message: "Sent." }));
  const recordSent = vi.fn<BulkSendDeps<string>["recordSent"]>(async (ids) => ({ confirmed: ids }));
  const onRecorded = vi.fn();
  const queue = new BulkSendQueue<string>({ emails, leftOut: [] }, { parties: PARTIES, send, recordSent, onRecorded, now: () => "2026-11-20T10:00:00.000Z", newKey: () => `key-${++keys}-0000`, ...over });
  const statuses = () => queue.getSnapshot().emails.map((email) => email.status);
  return { queue, send, recordSent, onRecorded, statuses };
}
const answers = (...list: BulkSendAnswer[]) => async () => list.shift() ?? { status: "sent" as const, message: "Sent." };
const failed: BulkSendAnswer = { status: "failed", message: "Refused." };
const unclear: BulkSendAnswer = { status: "unclear", message: "Lost." };
const sent: BulkSendAnswer = { status: "sent", message: "Sent." };

describe("sending the queue", () => {
  it("sends nothing until start, then one at a time, one key each, and records each confirmed e-mail", async () => {
    let busy = 0;
    const { queue, send, recordSent, statuses } = make();
    send.mockImplementation(async () => { expect(++busy).toBe(1); await Promise.resolve(); busy--; return sent; });
    queue.edit("alpha ltd#1", { subject: "Changed" });
    expect(send).not.toHaveBeenCalled();
    queue.setInclude("beta ltd#1", false);
    await queue.start();
    expect(statuses()).toEqual(["sent", "skipped", "sent"]);
    expect(send.mock.calls.map(([email, key]) => [email.subject, refs(email), key])).toEqual([["Changed", ["INV-1"], "key-1-0000"], ["Invoices INV-3", ["INV-3"], "key-2-0000"]]);
    expect(recordSent.mock.calls).toEqual([[["id-1"], "2026-11-20T10:00:00.000Z"], [["id-3"], "2026-11-20T10:00:00.000Z"]]);
    expect(queueSummary(queue.getSnapshot().emails)).toBe("2 sent, 1 skipped");
  });

  it("a double click, or a second start afterwards, sends nothing twice", async () => {
    const { queue, send } = make();
    await Promise.all([queue.start(), queue.start(), queue.retryFailed()]);
    await queue.start();
    await queue.retryFailed();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("one failure doesn't stop the rest; retry sends the failed one only, with the same key for the same content", async () => {
    const { queue, send, statuses, recordSent } = make();
    send.mockImplementation(answers(sent, failed, sent, sent));
    await queue.start();
    expect(statuses()).toEqual(["sent", "failed", "sent"]);
    expect(recordSent).toHaveBeenCalledTimes(2);
    await queue.retryFailed();
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls[3][0].partyKey).toBe("beta ltd");
    expect(send.mock.calls[3][1]).toBe(send.mock.calls[1][1]);
    expect(statuses()).toEqual(["sent", "sent", "sent"]);
  });

  it("a failed e-mail that was corrected is a new e-mail with a new key; a sent one can't be changed", async () => {
    const { queue, send } = make();
    send.mockImplementation(answers(sent, failed));
    await queue.start();
    queue.edit("beta ltd#1", { to: "accounts@beta.acme.example" });
    queue.edit("alpha ltd#1", { to: "other@alpha.acme.example" });
    await queue.retryFailed();
    expect(send.mock.calls[3][0].to).toBe("accounts@beta.acme.example");
    expect(send.mock.calls[3][1]).not.toBe(send.mock.calls[1][1]);
    expect(queue.getSnapshot().emails[0].to).toBe("pay@alpha.acme.example");
  });

  it("an unclear e-mail is not recorded, not retried as failed, locked, and checked again with the same key", async () => {
    const { queue, send, statuses, recordSent } = make();
    send.mockImplementation(answers(unclear, sent, sent, failed, sent));
    await queue.start();
    expect(statuses()).toEqual(["unclear", "sent", "sent"]);
    expect(recordSent).toHaveBeenCalledTimes(2);
    await queue.retryFailed();
    expect(send).toHaveBeenCalledTimes(3);
    queue.edit("alpha ltd#1", { to: "other@alpha.acme.example" });
    await queue.checkAgain("alpha ltd#1");
    // An error now doesn't prove that the first one didn't go.
    expect(statuses()[0]).toBe("unclear");
    await queue.checkAgain("alpha ltd#1");
    expect(statuses()[0]).toBe("sent");
    expect(send.mock.calls.slice(3).map(([email, key]) => [email.to, key])).toEqual([["pay@alpha.acme.example", send.mock.calls[0][1]], ["pay@alpha.acme.example", send.mock.calls[0][1]]]);
  });

  it("a send that throws is unclear, never failed", async () => {
    const { queue, send, statuses } = make();
    send.mockRejectedValueOnce(new Error("gone"));
    await queue.start();
    expect(statuses()).toEqual(["unclear", "sent", "sent"]);
  });

  it("a draft for Approvals is neither sent nor recorded", async () => {
    const { queue, send, statuses, recordSent } = make();
    send.mockImplementation(answers({ status: "drafted", message: "Draft." }));
    await queue.start();
    expect(statuses()[0]).toBe("drafted");
    expect(recordSent).toHaveBeenCalledTimes(2);
    await queue.retryFailed();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("cancel lets the one being sent finish and be recorded, and stops the rest", async () => {
    let answer!: (value: BulkSendAnswer) => void;
    const { queue, send, statuses, recordSent } = make();
    send.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const running = queue.start();
    expect(statuses()).toEqual(["sending", "queued", "queued"]);
    queue.cancel();
    answer(sent);
    await running;
    expect(statuses()).toEqual(["sent", "cancelled", "cancelled"]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(recordSent).toHaveBeenCalledTimes(1);
  });

  it("cancelling a retry leaves the ones not tried as failed", async () => {
    const { queue, send, statuses } = make();
    send.mockImplementation(answers(failed, failed, sent, sent));
    await queue.start();
    const running = queue.retryFailed();
    queue.cancel();
    await running;
    expect(statuses()).toEqual(["sent", "failed", "sent"]);
  });

  it("an answer that would be the same for all stops the queue with the reason", async () => {
    const { queue, send, statuses } = make();
    send.mockImplementation(answers({ ...failed, stop: "Signed out." }));
    await queue.start();
    expect(send).toHaveBeenCalledTimes(1);
    expect(statuses()).toEqual(["failed", "cancelled", "cancelled"]);
    expect(queue.getSnapshot().stopped).toBe("Signed out.");
  });

  it("documents the database didn't confirm are named, and the e-mail stays sent", async () => {
    const emails = plan([doc(1, "Alpha Ltd"), doc(2, "Alpha Ltd"), doc(3, "Beta Ltd")]);
    const recordSent = vi.fn(async (ids: string[]) => { if (ids.includes("id-3")) throw new Error("offline"); return { confirmed: ["id-1"] }; });
    const { queue, onRecorded, statuses } = make(emails, { recordSent });
    await queue.start();
    expect(statuses()).toEqual(["sent", "sent"]);
    expect(queue.getSnapshot().emails.map((email) => email.unrecorded)).toEqual([["INV-2"], ["INV-3"]]);
    expect(onRecorded.mock.calls).toEqual([[["id-1"], "2026-11-20T10:00:00.000Z"]]);
  });
});

describe("saving a typed address", () => {
  const missing = [party("Alpha Ltd", "", "p-1")];
  it("saves to that record, includes that e-mail and fills in the party's other blank ones without including them", async () => {
    const saveEmail = vi.fn(async (record: BulkSendParty, email: string) => ({ ...record, email }));
    const { queue } = make(plan([1, 2].map((n) => doc(n, "Alpha Ltd", {}, 2 * MB)), missing), { parties: missing, saveEmail });
    queue.edit("alpha ltd#1", { to: "New@alpha.acme.example" });
    await queue.saveEmail("alpha ltd#1");
    expect(saveEmail.mock.calls).toEqual([[missing[0], "new@alpha.acme.example"]]);
    const { emails, parties } = queue.getSnapshot();
    expect(emails.map((email) => [email.include, email.to])).toEqual([[true, "New@alpha.acme.example"], [false, "new@alpha.acme.example"]]);
    expect(emailWarnings(emails[0], onFileFor(emails[0].documents, parties), "customer")).toEqual([]);
  });

  it("a save that fails leaves the e-mail out and says so", async () => {
    const { queue } = make(plan([doc(1, "Alpha Ltd")], missing), { parties: missing, saveEmail: async () => { throw new Error("x"); }, errorText: () => "Someone else changed it." });
    queue.edit("alpha ltd#1", { to: "new@alpha.acme.example" });
    await queue.saveEmail("alpha ltd#1");
    expect(queue.getSnapshot()).toMatchObject({ savingId: null, emails: [{ include: false, message: "The address wasn't saved. Someone else changed it." }] });
  });
});

it("only answers about everyone stop the queue", () => {
  expect(stopReason(401, {})).toMatch(/session has ended/);
  expect(stopReason(503, { code: "no_provider", error: "x" })).toMatch(/no way to send/);
  expect(stopReason(403, { error: "Forbidden" })).toMatch(/can't send/);
  expect(stopReason(403, { error: "Confirm your authenticator code first.", code: "mfa_required" })).toMatch(/authenticator/);
  expect(stopReason(429, { code: "rate_limited" })).toMatch(/Too many/);
  expect(stopReason(403, { error: "This can only be sent to the customer's e-mail address on file or to your own team." })).toBeNull();
  for (const status of [200, 400, 404, 409, 413, 500, 502]) expect(stopReason(status, { error: "x" })).toBeNull();
});
