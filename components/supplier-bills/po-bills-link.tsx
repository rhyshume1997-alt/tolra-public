"use client";

/**
 * A link from a purchase order's detail box to the supplier bills screen (Track F, p193), starting a new bill on that order. Shown only while the
 * company has Supplier bills switched on and the person is admin or office; issued orders only.
 * Inputs: the PO's id and status. Outputs: a link, nothing else. Must not change: it never saves anything.
 */
import Link from "next/link";

import { inboxLinkHref } from "@/lib/supplier-side/email-link";
import { SUPPLIER_BILLS_ON_MARKER, canUseSupplierSide } from "@/lib/supplier-side/switches";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

export function PoBillsLink({ purchaseOrderId, status }: { purchaseOrderId: string; status: string }) {
  const on = useCompanyUiSwitch(SUPPLIER_BILLS_ON_MARKER);
  const { activeRole } = useUser();
  if (!on || !canUseSupplierSide(activeRole) || purchaseOrderId.startsWith("demo-") || status === "draft" || status === "cancelled") return null;
  return (
    <p data-testid="po-bills-link">
      <Link className="underline" href={inboxLinkHref("/purchase-orders/bills", { purchaseOrderId })}>Enter a supplier bill for this order</Link>
    </p>
  );
}
