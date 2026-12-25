/**
 * BOUNDARY (module 3, RFQ): the RFQ list's three reads, begun at the tap or refresh that opens the page (lib/list-read.ts).
 * Inputs: none. Outputs: `earlyRead` for lib/early-read-pages.ts; `rfqsBegun`: the RFQs, the quotes made from them and the e-mails they came from, for
 * the page's own first load, or null: the page then asks by itself.
 * Must not change: the same three questions as the page's (app/(dashboard)/rfq/page.tsx loadRfqs; tests/unit/list-early-reads.test.ts compares them);
 * anything saved on Quotes, RFQ or Sales Orders since they began makes the page ask again. The page takes them through readNewest.
 */
import { fetchAll } from "@/lib/fetch-all";
import { listRead } from "@/lib/list-read";
import { beginSalesRead } from "@/lib/quotes/sales-cache";
import { everyRow } from "@/lib/rfq/every-row";

export const { earlyRead, begunFor: rfqsBegun } = listRead({
  path: "/rfq", question: "every RFQ, its quotes and its e-mails", begin: beginSalesRead,
  read: (client) => Promise.all([
    fetchAll((from, to) => client.from("rfqs").select("*").order("created_at", { ascending: false }).order("id").range(from, to)),
    everyRow((from, to) => client.from("quotes").select("id, quote_ref, status, rfq_id, created_at").not("rfq_id", "is", null).order("created_at", { ascending: true }).order("id").range(from, to)),
    everyRow((from, to) => client.from("inbound_emails").select("id, rfq_id, received_at").not("rfq_id", "is", null).order("id").range(from, to)),
  ]).then((parts) => {
    // The page says so when its own quotes or e-mails can't be read; a failure of these is no news yet.
    for (const part of [parts[1], parts[2]]) if (part.error) throw part.error;
    return parts;
  }),
});
