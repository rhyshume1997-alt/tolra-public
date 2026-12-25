/**
 * BOUNDARY (module 5, Customers): the saved customers and their credits, begun at the tap or refresh that opens the page (lib/list-read.ts).
 * Inputs: none. Outputs: `earlyRead` for lib/early-read-pages.ts; `customersForVisit` for the page's own load.
 * Must not change: the same two reads as the page's, handed over together, so the list never shows without its credits or their warning; a customer
 * saved, or an invoice, payment or credit note changed (a credit is made of those), anywhere in this tab since they began
 * makes the page ask again. The names on documents are not among them: the page reads those last.
 */
import { loadCustomerCredits, type CustomerCreditsState } from "@/lib/customer-credits";
import { type CustomerRecord, readAllCustomers } from "@/lib/customers";
import { directoryChanges } from "@/lib/directory-cache";
import { module4Changes } from "@/lib/invoices/invoice-cache";
import { listRead, sinceCount } from "@/lib/list-read";

export const { earlyRead, forVisit: customersForVisit } = listRead({
  path: "/customers", question: "every customer and their credit", begin: sinceCount(() => directoryChanges() + module4Changes()),
  read: async (client): Promise<[CustomerRecord[], CustomerCreditsState]> => {
    const [customers, credits] = await Promise.all([readAllCustomers(client), loadCustomerCredits(client)]);
    // Credits that couldn't be loaded come back as "unavailable", not as an error: the page asks once itself before it says so.
    if (credits.status !== "loaded") throw new Error("The customers' credits could not be read ahead.");
    return [customers, credits];
  },
});
