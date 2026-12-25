/**
 * BOUNDARY (module 5, Suppliers): the Suppliers page's read, begun at the tap or refresh that opens it (lib/list-read.ts).
 * Inputs: none. Outputs: `earlyRead` for lib/early-read-pages.ts; `suppliersForVisit` for the page's own load.
 * Must not change: the same read as the page's; a supplier saved anywhere in this tab since it began makes the page ask again.
 */
import { directoryChanges } from "@/lib/directory-cache";
import { listRead, sinceCount } from "@/lib/list-read";
import { readSuppliers } from "@/lib/supabase-business";

export const { earlyRead, forVisit: suppliersForVisit } = listRead({ path: "/suppliers", question: "every supplier", begin: sinceCount(directoryChanges), read: readSuppliers });
