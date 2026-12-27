"use client";

/**
 * BOUNDARY (Module 7 — Shared UI & Shell).
 * Inputs: server-primed ShellBrand, toolyTour flag, and children routes.
 * Outputs: authenticated dashboard chrome (Sidebar, Topbar, QuickSearch, ToolyFloat, RaiseIssueButton, AdminTour) and a geometry-matched loading shell.
 * Must not change: offline identity expiry notice, auth redirect to /login, print:p-0 / pb-28 main clearance, or idle sign-out hooks; and what
 * this tab keeps in memory for an instant return visit (lists, pages) never outlives the person and company it was read for.
 */
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";

import { ContactContext, OpeningContact, type ContactDraft } from "@/components/settings/company-contact";
import type { CompanyContact } from "@/lib/server/company-contact";
import { OpeningSettings } from "@/components/dashboard/opening-settings";
import { OpeningContext, OpeningTiles } from "@/components/dashboard/opening-counts";
import type { OpeningCounts } from "@/lib/server/dashboard-opening";
import { DisplayNamePrompt } from "@/components/display-name";
import { RaiseIssueButton } from "@/components/issues/raise-issue-button";
import { OfflineBanner } from "@/components/offline-banner";
import { QuickSearch } from "@/components/quick-search";
import { Sidebar } from "@/components/sidebar";
import { SupportBanner } from "@/components/support-banner";
import { ThemeColour } from "@/components/theme-colour";
import dynamic from "next/dynamic";
import { Topbar } from "@/components/topbar";
import { Skeleton } from "@/components/ui/skeleton";
import { UiV2Skin } from "@/components/ui/ui-v2-skin";
import { type ShellBrand, shellColours } from "@/lib/brand-pending";
import { rememberBrand } from "@/lib/branding";
import { primeShellBrand, resetCompanyProfile } from "@/lib/company";
import { resetEmailProviderConnected } from "@/lib/email/provider-connected";
import { forgetKeptLists } from "@/lib/kept-lists";
import { OFFLINE_IDENTITY_MAX_AGE_HOURS, OfflineIdentityExpiredError } from "@/lib/offline/identity-age";
import { useDateFormatPreference } from "@/lib/date-format-preference";
import { useIdleSignOut } from "@/lib/use-idle-sign-out";
import { runsInboxCheck, useInboxAutoCheck } from "@/lib/inbox-auto-check";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { friendlyError } from "@/lib/friendly-error";
import { UserProvider, useUser } from "@/lib/use-user";

// The floating helper starts hidden and is only used after sign-in.
const ToolyFloat = dynamic(() => import("@/components/tooly/tooly-float")
  .then((module) => module.ToolyFloat)
  .catch(() => () => null), { ssr: false });

// Setup is admin-only. Keep its code and checklist off the office startup path.
const CompanySetupGuide = dynamic(() => import("@/components/company-setup-guide")
  .then((module) => module.CompanySetupGuide), { ssr: false });

// The tour only mounts after sign-in. A missing chunk offline must not take down the dashboard.
const AdminTour = dynamic(() => import("@/components/tooly/tour/admin-tour")
  .then((module) => module.AdminTour)
  .catch(() => () => null), { ssr: false });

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
 * What this tab keeps in memory so that going back to a page is instant belongs to one person in one company. Signing out, a company switch and
 * access ending load the app afresh, which empties it. This covers the ways out that don't: a page answered with "sign in again", "set up two-step
 * sign-in" or "choose a password" opens that screen inside the same document. The lists are forgotten when the person or the company changes or
 * the frame closes. Next's kept pages are dropped too: they hold the same answer for every tab, which would send the person straight back to that
 * screen once they are done with it. On the sign-in page the next person may be from another company, so this one's details go as well.
 */
function useForgetOnLeaving(keptFor: string | null) {
  const router = useRouter();
  useEffect(() => {
    if (!keptFor) return;
    return () => forgetKeptLists();
  }, [keptFor]);
  useEffect(() => () => {
    if (window.location.pathname === "/login") {
      resetCompanyProfile();
      resetEmailProviderConnected();
    }
    router.refresh();
  }, [router]);
}

function ShellInner({ children, toolyTour, opening, contact }: { contact: CompanyContact | null; opening: OpeningCounts | null; children: React.ReactNode; toolyTour: boolean }) {
  const router = useRouter();
  const { user, profile, loading, error, activeRole, session } = useUser();
  const path = usePathname();
  const [initial, setInitial] = useState(opening);
  const [firstContact, setFirstContact] = useState(contact);
  const draft = useRef<ContactDraft | null>(null);
  const admin = path === "/settings" && contact && !error && user?.id === contact.userId && profile?.active
    && profile.organization_id === contact.orgId && activeRole === "admin" && session?.role === "admin"
    && session.user_id === contact.userId && session.organization_id === contact.orgId && !session.secondary_role
    && !session.support && !session.platform_admin && !session.read_only && !session.needs_choice && !session.hidden_sections.length;
  useEffect(() => {
    if (!loading || error || path !== "/settings") setFirstContact(null);
    if (!admin) draft.current = null;
  }, [loading, error, path, admin]);
  const onDashboard = path === "/dashboard";
  const matches = initial && onDashboard && user?.id === initial.userId && profile?.organization_id === initial.orgId && activeRole === "office";
  useEffect(() => {
    if (!onDashboard || error || (!loading && !matches)) setInitial(null);
  }, [onDashboard, loading, error, matches]);
  const picker = opening?.canPick && onDashboard && !error && (loading ? initial && !user : user?.id === opening.userId
    && profile?.organization_id === opening.orgId && activeRole === "office")
    ? <OpeningSettings key="opening-settings" counts={opening} loading={loading} /> : null;
  // Signs this device out after the idle limit for the role being worked as (lib/session-policy.ts).
  useIdleSignOut(activeRole, Boolean(user && profile));
  useRememberBrand(user && profile ? profile.organization_id : null);
  useForgetOnLeaving(user && profile ? `${user.id} ${profile.organization_id}` : null);
  // Admin and office: the server checks the company's inbox every few minutes while this tab is visible (lib/inbox-auto-check.ts).
  useInboxAutoCheck(Boolean(supabase && user && runsInboxCheck(profile)));
  // The person's own date format (Account Settings; migration 109), primed before the page renders. A change re-renders this shell
  // (sidebar, top bar, offline banner) at once; the page content picks it up on its next render or navigation, never by redrawing it,
  // so an open dialog or an unsaved edit is never lost.
  useDateFormatPreference(user?.id);

  // The middleware sends people here when an admin has hidden the page they asked for.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("blocked") !== "1") return;
    // Next tick: this effect runs before the root layout's <Toaster> has subscribed.
    setTimeout(() => toast.info("You don't have access to that page. Ask your administrator if you need it."), 0);
    url.searchParams.delete("blocked");
    window.history.replaceState(null, "", url.pathname + url.search);
  }, []);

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
            {firstContact && path === "/settings" && !user && !error ? <OpeningContact contact={firstContact} draft={draft} />
              : initial && onDashboard && !user && !error ? <OpeningTiles counts={initial} showSettings /> : <>
            <Skeleton className="h-9 w-56" />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
            <Skeleton className="h-72 w-full" />
            </>}
          </div>
        </div>
        {picker}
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
        <main className="w-full px-4 pt-6 pb-28 md:px-6 md:pt-8 md:pb-24 desk:px-8 desk:pt-8 desk:pb-24 print:p-0"><DisplayNamePrompt /><OfflineBanner />{activeRole === "admin" && <CompanySetupGuide key={profile?.organization_id ?? "none"} />}
          <OpeningContext.Provider value={matches && initial ? { counts: initial, consume: () => setInitial(null) } : null}>
            <ContactContext.Provider value={admin ? draft : null}>{children}</ContactContext.Provider>
          </OpeningContext.Provider>
        </main>
      </div>
      {/* Ctrl+K, Cmd+K or the menu's Search button: find a record from any page (components/quick-search). */}
      <QuickSearch />
      <ToolyFloat />
      {/* Raise an issue: every role; shows only while the company has the issues:on marker (components/issues). */}
      <RaiseIssueButton />
      {/* First-login admin tour: shows nothing unless the server flag, the company marker and the admin role all agree (components/tooly/tour). */}
      <AdminTour envOn={toolyTour} />
      {picker}
    </div>
  );
}

/**
 * `company` is the brand (name, colours, logo URL) the server read for this session (app/(dashboard)/layout.tsx), or undefined: the
 * browser reads the company as before. It is held until the full profile loads (lib/company.ts primeShellBrand), and its colours
 * go into the server HTML, so the first paint already wears the company's brand (no neutral placeholder, no product navy).
 */
export function DashboardShell({ children, company, opening = null, contact = null, toolyTour = false }: { contact?: CompanyContact | null; opening?: OpeningCounts | null; children: React.ReactNode; company?: ShellBrand; toolyTour?: boolean }) {
  // Held once per page load (browser only) before the children render. The loading state can include the server-verified dashboard counts for this request.
  useState(() => { if (company) primeShellBrand(company); return null; });
  const colours = company ? shellColours(company, false) : null;
  return (
    <UserProvider>
      {/* Hex colours only (shellColours validates them), so nothing else can reach CSS. */}
      {colours ? <style>{`:root{--brand:${colours.primary};--brand-accent:${colours.accent};--brand-ink:${colours.ink}}`}</style> : null}
      <ShellInner contact={contact} opening={opening} toolyTour={toolyTour}>{children}</ShellInner>
    </UserProvider>
  );
}
