"use client";

/**
 * A link from the Job Board header to the customer complaints screen (Track F, p195). Shown only while the company has Customer complaints
 * switched on and the person is admin or office.
 * Inputs: none. Outputs: a link, nothing else. Must not change: it never saves anything.
 */
import Link from "next/link";

import { COMPLAINTS_ON_MARKER, canUseSupplierSide } from "@/lib/supplier-side/switches";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

export function ComplaintsLink() {
  const on = useCompanyUiSwitch(COMPLAINTS_ON_MARKER);
  const { activeRole } = useUser();
  if (!on || !canUseSupplierSide(activeRole)) return null;
  return (
    <Link data-testid="complaints-link" className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium hover:bg-slate-50" href="/jobs/complaints">
      Complaints
    </Link>
  );
}
