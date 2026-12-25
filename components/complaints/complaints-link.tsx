"use client";

/**
 * The "Complaints" link on the Customers page. Renders nothing unless the company switch complaints:on is on (confirmed server settings; OFF by
 * default), so the Customers page is unchanged for every company that hasn't switched it on. Inputs: none. Output: a link to
 * /customers/complaints. Must not change: no reads or writes here.
 */
import { MessageSquareWarning } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ReadyLink } from "@/components/ui/ready-link";
import { COMPLAINTS_ON_MARKER } from "@/lib/complaints/complaints";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";

export function ComplaintsLink() {
  const on = useCompanyUiSwitch(COMPLAINTS_ON_MARKER);
  if (!on) return null;
  return (
    <Button asChild variant="outline" className="min-h-11">
      <ReadyLink href="/customers/complaints" data-testid="customers-complaints-link"><MessageSquareWarning className="size-4" /> Complaints</ReadyLink>
    </Button>
  );
}
