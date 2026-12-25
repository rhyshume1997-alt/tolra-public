/**
 * BOUNDARY (module 7, Shell: the frame around every signed-in page, server side). Inputs: the signed-in session's cookies and the server's flags.
 * Outputs: the shell, sent at once with its loading screen; the company's brand follows in the same answer as soon as it has been read.
 * Must not change: the brand is read as the signed-in person under RLS, only its few public fields are sent, and nothing here waits for it: the
 * shell keeps its loading screen until the brand is there (components/dashboard-shell.tsx), so no other brand is ever painted first.
 */
import { Suspense } from "react";
import { connection } from "next/server";

import { AiFeaturesProvider } from "@/components/ai-features";
import { DashboardShell } from "@/components/dashboard-shell";
import { DrawsNothingOnError } from "@/components/draws-nothing-on-error";
import { SettingsCspBoundary } from "@/components/security/settings-csp-boundary";
import { UiV2Skin } from "@/components/ui/ui-v2-skin";
import { aiFinanceCheckEnabled } from "@/lib/ai/finance-check/flag";
import { aiHelperEnabled } from "@/lib/ai-helper/flag";
import { toolyTourEnvEnabled } from "@/components/tooly/tour/tour-switch";
import { type ShellBrand, shellBrandFrom, shellColours } from "@/lib/brand-pending";
import { createSupabaseServerClient } from "@/lib/server/auth";

const COMPANY_READ_TIMEOUT_MS = 1000;

/**
 * The signed-in company's brand (name, colours, logo URL), read on the server AS THE SIGNED-IN USER (their own session cookie, never
 * the service role), so RLS answers with this session's company only: the same read the browser makes (lib/company.ts
 * loadCompanyProfile). It lets the shell paint the company's name, colours and logo first time. Only those fields leave this
 * function: the rest of the profile (address, VAT number, bank details...) is never put into the page HTML, and the browser reads
 * it itself as before. Any error, no row, no session or a slow answer is undefined (offline pages keep working).
 */
async function readCompany(): Promise<ShellBrand | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const supabase = await createSupabaseServerClient();
    if (!supabase) return undefined;
    const read = supabase.from("organization_settings").select("organization_id, company_profile").maybeSingle()
      // No row is left to the browser too (it may be a session the server could not see): only a row it found is handed over.
      .then(({ data, error }): ShellBrand | undefined => (error || !data || typeof data.organization_id !== "string" ? undefined : shellBrandFrom(data.organization_id, data.company_profile) ?? undefined));
    return await Promise.race([read, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), COMPANY_READ_TIMEOUT_MS); })]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The company's colours in the page's own HTML, before any script has run. Cut off on the way, nothing is lost: ThemeColour sets them again. Hex colours only (shellColours checks them), so nothing else can reach CSS. */
async function BrandColours({ brand }: { brand: Promise<ShellBrand | undefined> }) {
  const company = await brand;
  if (!company) return null;
  const { primary, accent, ink } = shellColours(company, false);
  return <style>{`:root{--brand:${primary};--brand-accent:${accent};--brand-ink:${ink}}`}</style>;
}

export default async function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Every page in this frame is made for the person who asks for it, never at build time.
  await connection();
  // Never rejects (readCompany answers undefined instead), and not waited for: the page's scripts start downloading meanwhile.
  const brand = readCompany();
  return (
    // toolyTour: whether the Tooly tour may show, as a plain boolean. ON by default; off only when TOOLY_TOUR_DISABLED is exactly "true"
    // (components/tooly/tour/tour-switch.ts). The role (admin, office, workshop) still decides which tour, and a viewer gets none.
    // AI features this server has on: plain booleans only (the env var stays on the server). All off by default. Outside the shell, so
    // the sidebar (inside it) can show the AI item too.
    <AiFeaturesProvider value={{ financeCheck: aiFinanceCheckEnabled(), aiHelper: aiHelperEnabled() }}>
      <DrawsNothingOnError><Suspense fallback={null}><BrandColours brand={brand} /></Suspense></DrawsNothingOnError>
      <DashboardShell company={brand} toolyTour={toolyTourEnvEnabled()}><UiV2Skin /><SettingsCspBoundary />{children}</DashboardShell>
    </AiFeaturesProvider>
  );
}
