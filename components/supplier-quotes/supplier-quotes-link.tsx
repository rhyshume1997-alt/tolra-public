"use client";

/**
 * A link from the Purchase orders header to the supplier quotes screen (Track F, p194). Shown only while the company has Supplier quotes
 * switched on and the person is admin or office.
 * Inputs: none. Outputs: a link, nothing else. Must not change: it never saves anything.
 */

import { ReadyLink } from "@/components/ui/ready-link";
import { SUPPLIER_QUOTES_ON_MARKER, canUseSupplierSide } from "@/lib/supplier-side/switches";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

export function SupplierQuotesLink() {
  const on = useCompanyUiSwitch(SUPPLIER_QUOTES_ON_MARKER);
  const { activeRole } = useUser();
  if (!on || !canUseSupplierSide(activeRole)) return null;
  return (
    <ReadyLink data-testid="supplier-quotes-link" className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium hover:bg-slate-50" href="/purchase-orders/supplier-quotes">
      Supplier quotes
    </ReadyLink>
  );
}
