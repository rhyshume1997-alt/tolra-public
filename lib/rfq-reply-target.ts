// Which inbound e-mail an RFQ's Reply / View opens (the RFQ page). Review #772 M3: with proposal p184 every reply in a thread carries the
// thread's rfq_id, so one RFQ can have several inbound e-mails. Reply goes to the LATEST e-mail received for that RFQ (received time, then
// id, so the answer never depends on the order the database returned the rows in).
// INPUTS: inbound e-mail rows with rfq_id and received_at. OUTPUT: rfq id -> the inbound e-mail id to reply to. No reads, no writes.

export type InboundForRfq = { id: unknown; rfq_id: unknown; received_at?: unknown };

export function replyTargetByRfq(rows: readonly InboundForRfq[]): Map<string, string> {
  const at = (r: InboundForRfq) => {
    const t = typeof r.received_at === "string" ? Date.parse(r.received_at) : NaN;
    return Number.isNaN(t) ? -Infinity : t;
  };
  const latest = new Map<string, InboundForRfq>();
  for (const row of rows) {
    if (row.rfq_id === null || row.rfq_id === undefined || row.rfq_id === "") continue;
    const key = String(row.rfq_id);
    const seen = latest.get(key);
    if (!seen || at(row) > at(seen) || (at(row) === at(seen) && String(row.id) > String(seen.id))) latest.set(key, row);
  }
  return new Map([...latest].map(([rfq, row]) => [rfq, String(row.id)]));
}
