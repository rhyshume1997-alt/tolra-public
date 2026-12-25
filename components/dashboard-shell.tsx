"use client";

/**
 * BOUNDARY (Module 7 — Shared UI & Shell).
 * Inputs: the company's brand on its way from the server (ShellBrand), toolyTour flag, and children routes.
 * Outputs: authenticated dashboard chrome (Sidebar, Topbar, QuickSearch, ToolyFloat, RaiseIssueButton, AdminTour) and a geometry-matched loading shell.
 * Must not change: the loading shell stays until the brand has arrived or its time is up, so the first real paint wears the company's brand; offline identity expiry notice, auth redirect to /login, print:p-0 / pb-28 main clearance, or idle sign-out hooks (past the idle limit the loading shell stays until the sign-in page is there); and what
 * this tab keeps in memory for an instant return visit (lists, pages) never outlives the person and company it was read for. Quick search listens from the
 * first draw; the parts that only float over the page (Tooly, Raise an issue, the tour) come straight after it, EXTRAS_WAIT_MS at the latest.
 */
import { startTransition, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { CompanySetupGuide } from "@/components/company-setup-guide";
import { DisplayNamePrompt } from "@/components/display-name";
import { RaiseIssueButton } from "@/components/issues/raise-issue-button";
import { OfflineBanner } from "@/components/offline-banner";
import { QuickSearch } from "@/components/quick-search";
import { Sidebar } from "@/components/sidebar";
import { SupportBanner } from "@/components/support-banner";
import { ThemeColour } from "@/components/theme-colour";
import { ToolyFloat } from "@/components/tooly/tooly-float";
import { AdminTour } from "@/components/tooly/tour/tour-host";
import { Topbar } from "@/components/topbar";
import { Skeleton } from "@/components/ui/skeleton";
import { UiV2Skin } from "@/components/ui/ui-v2-skin";
import type { ShellBrand } from "@/lib/brand-pending";
import { rememberBrand } from "@/lib/branding";
import { useBrandKnown } from "@/lib/company/use-brand-known";
import { useForgetPersonOnClosing } from "@/lib/forget-person";
import { forgetKeptLists } from "@/lib/kept-lists";
import { OFFLINE_IDENTITY_MAX_AGE_HOURS, OfflineIdentityExpiredError } from "@/lib/offline/identity-age";
import { useDateFormatPreference } from "@/lib/date-format-preference";
import { useIdleSignOut } from "@/lib/use-idle-sign-out";
import { runsInboxCheck, useInboxAutoCheck } from "@/lib/inbox-auto-check";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { friendlyError } from "@/lib/friendly-error";
import { openDocumentAhead } from "@/lib/confirmed-reads";
import { UserProvider, useUser } from "@/lib/use-user";

// A page opened by its address (a refresh, a link from outside): the person, and the page's own rows, are asked for as soon as this code is here,
// before the frame is up. On the pages of lib/early-read-addresses.ts that has usually happened already, before React started
// (instrumentation-client.ts), and this does nothing. Nothing is shown or kept of either until the person is confirmed (lib/opening-check.ts, lib/confirmed-reads.ts).
if (typeof window !== "undefined") openDocumentAhead();

/**
 * After sign-in and after a company switch (both load the app afresh), asks the server to remember this session's company for the
 * next sign-in page (lib/branding.ts rememberBrand). Once per company per tab.
 */
function useRememberBrand(organizationId: string | null | undefined) {
  useEffect(() => {
    if (!organizationId || !supabase) return;
    void rememberBrand(organizationId);
  }, [organizationId]);
}

/**
 * What this tab keeps in memory so that going back to a page is instant belongs to one person in one company. The lists are forgotten when the
 * person or the company changes, and everything else of theirs with them when the frame closes (lib/forget-person.ts, shared with the view choice).
 */
function useForgetOnLeaving(keptFor: string | null) {
  useEffect(() => {
    if (!keptFor) return;
    return () => forgetKeptLists();
  }, [keptFor]);
  useForgetPersonOnClosing();
}

/** The parts that float over every page wait until the page itself has been drawn and the phone has a moment. Never longer than this. */
const EXTRAS_WAIT_MS = 600;

function AfterThePage({ children }: { children: React.ReactNode }) {
  const [due, setDue] = useState(false);
  useEffect(() => {
    const draw = () => startTransition(() => setDue(true));
    if (typeof window.requestIdleCallback !== "function") {
      const timer = setTimeout(draw, EXTRAS_WAIT_MS / 2);
      return () => clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(draw, { timeout: EXTRAS_WAIT_MS });
    return () => window.cancelIdleCallback(idle);
  }, []);
  return due ? children : null;
}

function ShellInner({ children, toolyTour, brandKnown }: { children: React.ReactNode; toolyTour: boolean; brandKnown: boolean }) {
  const router = useRouter();
  const { user, profile, loading: asking, error, activeRole } = useUser();
  // Signs this device out after the idle limit for the role being worked as (lib/session-policy.ts). Opened past that limit, the frame keeps its
  // loading screen until the sign-in page is there: no page, menu or record is drawn, and nothing of theirs is asked for.
  const locked = useIdleSignOut(activeRole, Boolean(user && profile));
  const signingIn = asking || locked;
  const loading = signingIn || !brandKnown;
  useRememberBrand(user && profile ? profile.organization_id : null);
  useForgetOnLeaving(user && profile ? `${user.id} ${profile.organization_id}` : null);
  // Admin and office: the server checks the company's inbox every few minutes while this tab is visible (lib/inbox-auto-check.ts).
  useInboxAutoCheck(Boolean(supabase && user && !locked && runsInboxCheck(profile)));
  // The person's own date format (Account Settings; migration 109), primed before the page renders. A change re-renders this shell
  // (sidebar, top bar, offline banner) at once; the page content picks it up on its next render or navigation, never by redrawing it,
  // so an open dialog or an unsaved edit is never lost.
  useDateFormatPreference(user?.id);

  useEffect(() => {
    if (!loading && !isSupabaseConfigured) {
      router.replace("/configuration-error");
      return;
    }

    if (!loading && supabase && !error && (!user || !profile)) {
      router.replace("/login");
    }
  }, [error, loading, profile, router, user]);

  if (loading) {
    return (
      <div className="min-h-screen bg-canvas" data-testid="shell-loading">
        <UiV2Skin />
        <div aria-hidden="true" className="hidden desk:block fixed inset-y-0 left-0 w-[248px] border-r border-slate-200/80 bg-white/80 dark:border-slate-800 dark:bg-slate-950/80 p-4 space-y-3">
          <Skeleton className="h-8 w-36" />
          <Skeleton className="mt-6 h-8 w-full" />
          <Skeleton className="h-8 w-5/6" />
          <Skeleton className="h-8 w-4/5" />
        </div>
        <div className="min-h-screen desk:pl-[248px]">
          <div aria-hidden="true" className="h-14 border-b border-slate-200/80 bg-white/80 dark:border-slate-800 dark:bg-slate-950/80 px-4 md:px-6 desk:px-8 flex items-center justify-between">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-8 w-24 rounded-full" />
          </div>
          <div className="w-full px-4 pt-6 pb-28 md:px-6 md:pt-8 md:pb-24 desk:px-8 desk:pt-8 desk:pb-24 space-y-6">
            <Skeleton className="h-9 w-56" />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
            <Skeleton className="h-72 w-full" />
          </div>
        </div>
      </div>
    );
  }

  if (!isSupabaseConfigured) return null;
  if (error instanceof OfflineIdentityExpiredError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div role="alert" className="max-w-md rounded-lg border border-amber-300 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-slate-950">Connect to sign in again</h1>
          <p className="mt-2 text-sm text-slate-600">
            {"This device has been offline for more than "}
            {OFFLINE_IDENTITY_MAX_AGE_HOURS}
            {" hours, so it can't be used offline any longer. Get back online and try again."}
          </p>
          <p className="mt-2 text-sm font-medium text-slate-800" data-testid="offline-kept">
            {error.pending
              ? `${error.pending} change${error.pending === 1 ? "" : "s"} you made offline ${error.pending === 1 ? "is" : "are"} still saved on this device and will be sent once you are back online.`
              : "Nothing you entered offline is waiting on this device."}
          </p>
          <button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand-hover">Try again</button>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div role="alert" className="max-w-md rounded-lg border border-red-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-slate-950">{"Can't load your account"}</h1>
          <p className="mt-2 text-sm text-slate-600">{friendlyError(error, "Can't reach the server. Check your connection and try again.")}</p>
          <button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand-hover">Retry</button>
        </div>
      </div>
    );
  }
  if (supabase && (!user || !profile)) return null;

  return (
    // Printing shows the page content only: no navigation, no shell spacing (print routes and any page).
    <div className="min-h-screen bg-canvas print:min-h-0 print:bg-white">
      <div className="print:hidden"><Sidebar /></div>
      <ThemeColour />
      <SupportBanner />
      <div className="min-h-screen desk:pl-[248px] print:min-h-0 print:pl-0">
        <Topbar />
        <main className="w-full px-4 pt-6 pb-28 md:px-6 md:pt-8 md:pb-24 desk:px-8 desk:pt-8 desk:pb-24 print:p-0"><DisplayNamePrompt /><OfflineBanner /><CompanySetupGuide key={profile?.organization_id ?? "none"} />{children}</main>
      </div>
      {/* Ctrl+K, Cmd+K or the menu's Search button: find a record from any page (components/quick-search). */}
      <QuickSearch />
      <AfterThePage>
      <ToolyFloat />
      {/* Raise an issue: every role; shows only while the company has the issues:on marker (components/issues). */}
      <RaiseIssueButton />
      {/* First-login admin tour: shows nothing unless the server flag, the company marker and the admin role all agree (components/tooly/tour). */}
      <AdminTour envOn={toolyTour} />
      </AfterThePage>
    </div>
  );
}

/**
 * `company` is the brand (name, colours, logo URL) the server is reading for this session (app/(dashboard)/layout.tsx), still on its way when
 * the page starts, or answering undefined: the browser reads the company as before. It is held until the full profile loads (lib/company.ts
 * primeShellBrand), once per page load. The server HTML has no company content but its colours: the shell renders its loading state there, and
 * the first paint after that already wears the company's brand (no neutral placeholder, no product navy).
 */
export function DashboardShell({ children, company, toolyTour = false }: { children: React.ReactNode; company?: Promise<ShellBrand | undefined>; toolyTour?: boolean }) {
  const brandKnown = useBrandKnown(company);
  return (
    <UserProvider>
      <ShellInner toolyTour={toolyTour} brandKnown={brandKnown}>{children}</ShellInner>
    </UserProvider>
  );
}
