// Prime the shell from this request only. Optional dashboard counts must never block sign-in or replace browser verification.
import { Suspense } from "react";
import { headers } from "next/headers";
import { readDashboardInitial, readOpeningCounts, readOpeningSettings } from "@/lib/server/dashboard-opening";
import { AiFeaturesProvider } from "@/components/ai-features";
// Both routes mount behind the authenticated shell. Load their scoped styles before revealing the controls.
import "@/components/dashboard/dashboard-redesign.module.css";
import "@/components/settings/settings-redesign.module.css";
import { DashboardShell } from "@/components/dashboard-shell";
import { SettingsCspBoundary } from "@/components/security/settings-csp-boundary";
import { UiV2Skin } from "@/components/ui/ui-v2-skin";
import { aiFinanceCheckEnabled } from "@/lib/ai/finance-check/flag";
import { aiHelperEnabled } from "@/lib/ai-helper/flag";
import { toolyTourEnvEnabled } from "@/components/tooly/tour/tour-switch";
import { type ShellBrand, shellBrandFrom } from "@/lib/brand-pending";
import { createSupabaseServerClient } from "@/lib/server/auth";

const COMPANY_READ_TIMEOUT_MS = 1000;

/**
 * The signed-in company's brand (name, colours, logo URL), read on the server AS THE SIGNED-IN USER (their own session cookie, never
 * the service role), so RLS answers with this session's company only: the same read the browser makes (lib/company.ts
 * loadCompanyProfile). It lets the shell paint the company's name, colours and logo first time. Only those fields leave this
 * function: the rest of the profile (address, VAT number, bank details...) is never put into the page HTML, and the browser reads
 * it itself as before. Any error, no row, no session or a slow answer is undefined (offline pages keep working).
 */
async function readCompany(opening: boolean, settingsOrg: string | null): Promise<ShellBrand | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = (async () => {
      const row = opening ? await readOpeningSettings() : await (await createSupabaseServerClient())
        ?.from("organization_settings").select("organization_id, company_profile").maybeSingle();
      const data = row?.data;
      if (row?.error || typeof data?.organization_id !== "string" || (settingsOrg && data.organization_id !== settingsOrg)) return undefined;
      return shellBrandFrom(data.organization_id, data.company_profile) ?? undefined;
    })();
    return await Promise.race([read, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), settingsOrg ? 150 : COMPANY_READ_TIMEOUT_MS); })]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export default async function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const request = await headers();
  const scope = request.get("x-tolra-dashboard-document");
  const hint = request.get("x-tolra-initial");
  if (!scope) return renderShell(children, null, request.get("x-tolra-settings-document"), hint);

  // Preserve one-pass HTML on a quick read. On a slow read the browser can load
  // the shell assets while the same request finishes under RLS. No data or
  // controls enter the fallback and there is no second read or shared promise.
  const shell = renderShell(children, scope, null, hint);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ready = await Promise.race([shell, new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), 550);
    })]);
    return ready ?? (
      <Suspense fallback={<div className="min-h-screen bg-canvas p-6" role="status">Loading dashboard…</div>}>
        {shell}
      </Suspense>
    );
  } finally {
    clearTimeout(timer);
  }
}

async function renderShell(children: React.ReactNode, scope: string | null, settingsOrg: string | null, hint: string | null) {
  // Include the verified links in the initial HTML so using a tile does not depend on hydration.
  // A missing, slow or inconsistent snapshot uses the ordinary browser verification path.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const [company, opening, initialData] = await Promise.all([
    readCompany(Boolean(scope || hint), settingsOrg),
    scope ? readOpeningCounts(scope, true) : null,
    hint ? Promise.race([
      readDashboardInitial(hint).catch(() => null),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), scope ? 550 : 250); }),
    ]).finally(() => clearTimeout(timer)) : null,
  ]);
  const verified = initialData && opening && initialData.user.id === opening.userId
    && initialData.session.organization_id === opening.orgId && initialData.session.organization_count === 1
    && initialData.organizations.length === 1
    ? { ...initialData, verifiedCompany: opening.orgId } : initialData;
  return (
    // toolyTour: whether the Tooly tour may show, as a plain boolean. ON by default; off only when TOOLY_TOUR_DISABLED is exactly "true"
    // (components/tooly/tour/tour-switch.ts). The role (admin, office, workshop) still decides which tour, and a viewer gets none.
    // AI features this server has on: plain booleans only (the env var stays on the server). All off by default. Outside the shell, so
    // the sidebar (inside it) can show the AI item too.
    <AiFeaturesProvider value={{ financeCheck: aiFinanceCheckEnabled(), aiHelper: aiHelperEnabled() }}>
      {/* Open the connection while the browser is still loading the auth client. */}
      {process.env.NEXT_PUBLIC_SUPABASE_URL && <link rel="preconnect" href={process.env.NEXT_PUBLIC_SUPABASE_URL} crossOrigin="anonymous" />}
      <DashboardShell initialData={verified?.verifiedCompany ? verified : null} settingsDocument={Boolean(settingsOrg)} company={company} opening={opening} toolyTour={toolyTourEnvEnabled()}><UiV2Skin /><SettingsCspBoundary />{children}</DashboardShell>
    </AiFeaturesProvider>
  );
}
