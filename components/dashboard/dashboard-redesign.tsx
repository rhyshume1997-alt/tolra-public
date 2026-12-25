/** Dashboard presentation. Existing role-specific sections supply their own data, actions and fallback states. Its styles are `.dashboard-layout` in app/globals.css: no style file of its own, or the page is held back for it. */
import type { ReactNode } from "react";

import { PageHeader, premiumTokens } from "@/components/ui/premium";

export function DashboardRedesign({ description, actions, children }: {
  description: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`${premiumTokens} dashboard-layout`} data-testid="dashboard-v2">
      <PageHeader title="Dashboard" description={description} actions={actions} />
      {children}
    </div>
  );
}
