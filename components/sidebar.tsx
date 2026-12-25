"use client";

/**
 * BOUNDARY (module 7, Shared UI sidebar): workspace navigation, organisation switch, account settings, quick search and tour replay triggers.
 * Inputs: signed-in user profile/orgs/roles, company settings/switches, the shared approval counts (lib/approval-count), and current pathname;
 * `openedByPerson`: this is the phone menu, just opened by a tap (components/topbar.tsx).
 * Outputs: navigation links keeping `prefetch={false}` (preventing mount-time middleware floods) with on-hover/focus intent prefetch and immediate pending highlight, also told to the top bar (lib/nav-pending); visible "Replay tour" button in footer uses requestTourReplay().
 * The page's own list read starts at the tap (lib/early-read), and the everyday lists of this person's menu are read ahead while the Dashboard is on the screen or the phone menu is open (lib/use-menu-reads).
 * The everyday tabs are fetched ahead when the mouse moves over the menu, the few used last when the phone menu is opened, and a page just left is kept for the way back (lib/ready-pages).
 * Must not change: tour gating rules, full-document load for /settings, role/flag nav filters, WCAG AA brand-ink contrast, and that no page is fetched ahead until the person uses the menu.
 */

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { needsFullDocumentLoad } from "@/lib/full-document-load";
import { usePathname, useRouter } from "next/navigation";
import { Lock, LogOut, Search, Settings } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useOrgSettings } from "@/lib/org-settings";
import { useAiFeatures } from "@/components/ai-features";
import { aiNavAvailable, canOpenDestination } from "@/lib/destinations";
import { canSeeIso, isoTemplatesEnabled } from "@/lib/iso/iso-switch";
import { navActive } from "@/lib/nav-active";
import { canSeeReports, reportsEnabled } from "@/lib/reports/reports-switch";
import { canSeeNcrRegister, ncrRegisterEnabled } from "@/lib/jobs/ncr-register-switch";
import { canSeeInbox, inboxFlowEnabled } from "@/lib/integrations/microsoft/inbox-flow-switch";
import { passwordProblem } from "@/lib/password";
import { changePasswordWithCode } from "@/lib/mfa-step-up";
import { useCodePrompt } from "@/components/authenticator-code-dialog";
import { useApprovalCount, usePendingReopenCount } from "@/lib/approval-count";
import { isCompanyPending } from "@/lib/brand-pending";
import { useShellCompany } from "@/lib/company";
import { databaseHas084 } from "@/lib/db-features";
import { friendlyError } from "@/lib/friendly-error";
import { requestQuickSearch } from "@/lib/quick-search-open";
import { startNavigation, staysHere, useNavPending } from "@/lib/nav-pending";
import { menuOpenPages, notePageUsed, sharedReadyPages } from "@/lib/ready-pages";
import { earlyReadPress, useMenuReads } from "@/lib/use-menu-reads";
import { useUser } from "@/lib/use-user";
import type { UserRole } from "@/types";
import { PRODUCT } from "@/lib/product";
import { useOfflineStatus } from "@/lib/offline/scope";
import { connectionState, roleLabel } from "@/lib/shell-status";
import { ConnectionDot } from "@/components/shell-status";
import { DisplayNameForm } from "@/components/display-name";
import { DateFormatSettings } from "@/components/date-format-settings";
import { requestTourReplay, useTourReplayAvailable } from "@/components/tooly/tour/tour-replay";
import { triggerHaptic } from "@/lib/ui/haptics";

type NavItem = {
  href: string;
  label: string;
  roles: UserRole[];
};

const navSections: { title: string; items: NavItem[] }[] = [
  {
    title: "Workspace",
    items: [
      { href: "/dashboard", label: "Dashboard", roles: ["admin", "office", "workshop", "viewer"] },
      { href: "/numbers", label: "Business Finances", roles: ["admin"] },
      // Only while the server has the AI helper on (aiNavAvailable); office and admin.
      { href: "/ai-helper", label: "AI", roles: ["admin", "office"] },
    ],
  },
  {
    title: "Sales Pipeline",
    items: [
      // Only while the company has the inbox flow switched on (inboxFlowEnabled); admin and office.
      { href: "/inbox", label: "Inbox", roles: ["admin", "office"] },
      { href: "/rfq", label: "RFQ Control Centre", roles: ["admin", "office"] },
      { href: "/quotes", label: "Quotes", roles: ["admin", "office"] },
      { href: "/sales-orders", label: "Sales Orders", roles: ["admin", "office"] },
    ],
  },
  {
    title: "Operations",
    items: [
      { href: "/jobs", label: "Job Board", roles: ["admin", "office", "workshop", "viewer"] },
      // Only while the company has the NCR register switched on (ncrRegisterEnabled); admin and office.
      { href: "/jobs/ncr", label: "NCR register", roles: ["admin", "office"] },
      { href: "/schedule", label: "Machine Schedule", roles: ["admin", "office", "workshop", "viewer"] },
      { href: "/time", label: "Weekly hours", roles: ["admin", "office", "workshop"] },
      { href: "/invoices", label: "Invoicing", roles: ["admin", "office"] },
      // Only while the company has Reports switched on (reportsEnabled); admin and office.
      { href: "/reports", label: "Reports", roles: ["admin", "office"] },
      { href: "/approval", label: "Needs Approval", roles: ["admin", "office"] },
      { href: "/purchase-orders", label: "Purchase Orders", roles: ["admin", "office"] },
      { href: "/delivery-notes", label: "Delivery Notes", roles: ["admin", "office", "workshop"] },
    ],
  },
  {
    title: "Resources",
    items: [
      { href: "/customers", label: "Customers", roles: ["admin", "office"] },
      { href: "/suppliers", label: "Suppliers", roles: ["admin", "office"] },
      { href: "/admin/users", label: "User Management", roles: ["admin"] },
      { href: "/admin/activity", label: "Activity", roles: ["admin"] },
      { href: "/admin/compliance", label: "Security", roles: ["admin"] },
      { href: "/admin/data", label: "Data", roles: ["admin"] },
      { href: "/admin/integrations", label: "Integrations", roles: ["admin"] },
      // Only while an admin has switched the ISO templates on (isoTemplatesEnabled); admin only.
      { href: "/admin/iso", label: "ISO templates", roles: ["admin"] },
      { href: "/settings", label: "Settings", roles: ["admin"] },
    ],
  },
];

/** The tabs people go between all day: fetched ahead together. Every other page only when the pointer or the keyboard reaches its link. */
const EVERYDAY_PAGES = new Set([
  "/dashboard", "/rfq", "/quotes", "/sales-orders", "/jobs", "/schedule", "/time", "/invoices", "/approval", "/purchase-orders",
  "/delivery-notes", "/customers", "/suppliers",
]);

/** The phone menu has slid in and been drawn before anything is fetched for it. */
const MENU_DRAWN_MS = 350;

export function SidebarContent({ onNavigate, openedByPerson = false }: { onNavigate?: () => void; openedByPerson?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [readyPages] = useState(() => sharedReadyPages((href) => router.prefetch(href)));
  useEffect(() => () => readyPages.stop(), [readyPages]);
  const pendingPath = useNavPending();
  const shownPath = useRef(pathname);
  useEffect(() => {
    if (EVERYDAY_PAGES.has(pathname)) notePageUsed(pathname);
    const left = shownPath.current;
    shownPath.current = pathname;
    // The page just left is kept as well, so going back to it is as quick. It waits for the new page's own reads.
    if (left !== pathname && EVERYDAY_PAGES.has(left)) readyPages.later(left);
  }, [pathname, readyPages]);
  const warmRoute = (href: string) => {
    if (needsFullDocumentLoad(href) || href === pathname) return;
    readyPages.one(href);
  };
  const { profile, organizations, switchOrganization, activeRole, setActiveRole, signOut, hasAnyRole, hiddenSections } = useUser();
  const orgSettings = useOrgSettings();
  // Account Settings dialog: the Replay tour button shows while the tour offers a replay, on any page (components/tooly/tour/tour-replay.ts).
  const [settingsOpen, setSettingsOpen] = useState(false);
  const canReplay = useTourReplayAvailable();
  const { aiHelper } = useAiFeatures();
  const connection = connectionState(useOfflineStatus());
  const { profile: company, loading: companyLoading } = useShellCompany();
  // Until the company is known the header shows a neutral placeholder, never the product name in the company's place (lib/brand-pending).
  const companyPending = isCompanyPending(company, companyLoading);
  const approvalCount = useApprovalCount();
  // 113: reopens waiting for an admin's sign-off count towards Needs Approval badge (admin and office, who see the queue).
  const reopenCount = usePendingReopenCount();
  const [logoFailed, setLogoFailed] = useState(false);
  const [switching, setSwitching] = useState(false);
  const passwordForm = useRef<HTMLFormElement>(null);
  const { requestCode, codeDialog } = useCodePrompt();
  const currentOrg = organizations.find((org) => org.is_current);
  const canChooseView = profile?.role === "admin" || Boolean(profile?.secondary_role);
  // Admin > Integrations is hidden until the database has 084 (lib/db-features databaseHas084); only an admin's sidebar asks.
  const isAdmin = hasAnyRole(["admin"]);
  const [has084, setHas084] = useState(false);
  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    void databaseHas084().then((value) => { if (active) setHas084(value); });
    return () => { active = false; };
  }, [isAdmin]);

  async function handleSwitchOrganization(organizationId: string) {
    if (organizationId === currentOrg?.organization_id) return;
    setSwitching(true);
    try {
      if (!(await switchOrganization(organizationId))) setSwitching(false);
    } catch (err) {
      setSwitching(false);
      toast.error(friendlyError(err, "Couldn't switch organisation. Try again."));
    }
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const currentPassword = String(form.get("currentPassword") || "");
    const password = String(form.get("password") || "");
    const confirmPassword = String(form.get("confirmPassword") || "");

    if (!currentPassword) {
      toast.error("Enter your current password.");
      return;
    }

    const problem = passwordProblem(password);
    if (problem) {
      toast.error(problem);
      return;
    }

    if (password !== confirmPassword) {
      toast.error("Passwords do not match.");
      return;
    }

    // Through the server, which checks the current password (without replacing this session) and applies the same rules as
    // everywhere else (length, and a known-breach check).
    const payload = JSON.stringify({ password, current_password: currentPassword });
    const outcome = await changePasswordWithCode(async () => {
      const response = await fetch("/api/auth/change-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: payload });
      return { ok: response.ok, status: response.status, body: (await response.json().catch(() => null)) as { error?: string; code?: string } | null };
    }, requestCode);
    if (outcome.result === "changed") {
      passwordForm.current?.reset();
      toast.success("Password updated.");
    } else if (outcome.result === "failed") {
      toast.error([400, 403, 503].includes(outcome.status) && outcome.error ? outcome.error : "Couldn't update your password. Try again.");
    }
  }

  const visibleOf = (section: (typeof navSections)[number]) => section.items.filter((item) => hasAnyRole(item.roles) && (item.href !== "/admin/integrations" || has084) && aiNavAvailable(item.href, Boolean(aiHelper)) && (item.href !== "/reports" || (canSeeReports(activeRole) && reportsEnabled(orgSettings.hiddenNav))) && (item.href !== "/admin/iso" || (canSeeIso(activeRole) && isoTemplatesEnabled(orgSettings.hiddenNav))) && (item.href !== "/jobs/ncr" || (canSeeNcrRegister(activeRole) && ncrRegisterEnabled(orgSettings.hiddenNav))) && (item.href !== "/inbox" || (canSeeInbox(activeRole) && inboxFlowEnabled(orgSettings.hiddenNav))) && canOpenDestination(item.href, { activeRole, hiddenSections, hiddenNav: orgSettings.hiddenNav }));
  const visibleHrefs = navSections.flatMap((section) => visibleOf(section).map((item) => item.href));
  const activeNav = navActive(pathname, visibleHrefs);
  const everydayPages = visibleHrefs.filter((href) => EVERYDAY_PAGES.has(href));
  // Opening the phone menu: the few pages this person is most likely to tap next, once per opening. A finger gives no warning before the tap.
  const atOpening = useRef(everydayPages);
  atOpening.current = everydayPages;
  useEffect(() => {
    if (!openedByPerson) return;
    const drawn = setTimeout(() => readyPages.all(menuOpenPages(atOpening.current, shownPath.current)), MENU_DRAWN_MS);
    return () => clearTimeout(drawn);
  }, [openedByPerson, readyPages]);
  const likelyPages = () => menuOpenPages(atOpening.current, shownPath.current);
  useMenuReads({ profile, role: activeRole, menu: visibleHrefs, pathname, opened: openedByPerson, openedAfter: MENU_DRAWN_MS, likely: likelyPages });
  // A real mouse movement over the menu, never the browser's own "the page moved under the mouse" and never a finger (its link is enough).
  const onMenuMove = (event: React.PointerEvent) => {
    if (event.pointerType === "mouse") readyPages.all(everydayPages.filter((href) => href !== pathname));
  };
  return (
    <div className="flex h-full flex-col bg-brand text-brand-ink">
      <div className="px-5 pb-5 pt-6">
        <div className="flex items-center gap-3">
          {companyPending ? (
            <div data-testid="company-pending" aria-hidden="true" className="size-12 shrink-0 animate-pulse rounded-xl bg-brand-ink/10" />
          ) : (company?.logoUrl || company?.logoSrc) && !logoFailed ? (
            <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-white p-1.5">
              {/* The cacheable URL (app/api/company-logo) first: after the first visit it comes from the browser's cache. */}
              <Image src={(company.logoUrl || company.logoSrc) as string} alt={`${company.name} logo`} width={48} height={48} unoptimized priority className="max-h-full w-auto object-contain" onError={() => setLogoFailed(true)} />
            </div>
          ) : (
            <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-brand-ink/10 text-base font-semibold tracking-tight">{company ? company.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 3).toUpperCase() : PRODUCT.monogram}</div>
          )}
          <div className="min-w-0">
            {/* The company first; the product is a small credit. */}
            {companyPending ? (
              <div aria-hidden="true" className="space-y-2"><div className="h-4 w-28 animate-pulse rounded-none bg-brand-ink/15" /><div className="h-2.5 w-12 animate-pulse rounded-none bg-brand-ink/10" /></div>
            ) : (
              <>
                <p className="truncate text-[0.95rem] font-semibold leading-tight tracking-tight">{company?.name ?? PRODUCT.name}</p>
                {company ? <p className="label-mono mt-1 text-brand-ink/70">{PRODUCT.name}</p> : null}
              </>
            )}
          </div>
        </div>
        {organizations.length > 1 ? (
          <select
            aria-label="Switch organisation"
            className="mt-4 h-10 pointer-coarse:h-11 w-full rounded-lg border border-brand-ink/15 bg-brand-ink/[0.06] px-2 text-sm text-brand-ink [&>option]:text-ink"
            value={currentOrg?.organization_id ?? ""}
            disabled={switching}
            onChange={(event) => void handleSwitchOrganization(event.target.value)}
          >
            {organizations.map((org) => <option key={org.organization_id} value={org.organization_id}>{org.name}</option>)}
          </select>
        ) : null}
        {/* The drawer closes first, so the search opens over the page and not over the menu. */}
        <button type="button" data-testid="quick-search-button" aria-keyshortcuts="Control+K Meta+K" onClick={() => { onNavigate?.(); requestQuickSearch(); }} className="mt-4 flex h-10 w-full items-center gap-2 rounded-lg border border-brand-ink/15 bg-brand-ink/[0.06] px-3 text-left text-sm text-brand-ink transition hover:bg-brand-ink/10 pointer-coarse:h-11">
          <Search aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">Quick search</span>
          <span aria-hidden="true" className="label-mono shrink-0 text-brand-ink/70 pointer-coarse:hidden">Ctrl K</span>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto pb-4" onPointerMove={onMenuMove}>
        {navSections.map((section) => {
          const visibleItems = visibleOf(section);
          if (!visibleItems.length) return null;

          return (
            <div key={section.title} className="mb-5">
              <p className="label-mono px-6 pb-2 text-brand-ink/70">{section.title}</p>
              <div className="space-y-0.5">
                {visibleItems.map((item) => {
                  const active = activeNav.current === item.href;
                  const parentActive = activeNav.parents.includes(item.href);
                  const pending = pendingPath === item.href && !active;
                  const queued = (approvalCount ?? 0) + (reopenCount ?? 0);
                  const badge = item.href === "/approval" && queued ? queued.toString() : null;
                  const linkClass = cn("flex min-h-10 items-center gap-3 px-6 py-2 pointer-coarse:min-h-11 text-[0.9rem] text-brand-ink/90 transition hover:bg-brand-ink/[0.07] hover:text-brand-ink active:bg-brand-ink/[0.16] active:scale-[0.99] motion-reduce:active:scale-100", (active || pending) && "bg-brand-ink/[0.12] font-semibold text-brand-ink", parentActive && "font-semibold text-brand-ink");
                  const onNavWarm = () => warmRoute(item.href);
                  const onNavPointerDown = (event: React.PointerEvent) => { if (event.isPrimary !== false) { if (event.button === 0) earlyReadPress.down(item.href); triggerHaptic("selection"); onNavWarm(); } };
                  const onNavPointerCancel = () => earlyReadPress.cancel();
                  const onNavClick = (event: React.MouseEvent) => {
                    // A click that opens a new tab or window leaves this page as it is; a click on the current page drops a pending one.
                    if (staysHere(event)) earlyReadPress.cancel();
                    else earlyReadPress.tap(item.href);
                    if (!staysHere(event)) startNavigation(item.href);
                    onNavigate?.();
                  };
                  const content = (
                    <>
                      <span className="min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">{item.label}</span>
                      {badge ? <span className="flex min-w-5 items-center justify-center bg-red-600 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">{badge}</span> : null}
                    </>
                  );
                  // Settings has its own Content-Security-Policy header (next.config.mjs, the PDF preview). A client-side navigation keeps the previous
                  // page's policy, so the entry to Settings is a normal document load (lib/full-document-load).
                  return needsFullDocumentLoad(item.href) ? (
                    <a key={item.href} href={item.href} onPointerDown={onNavPointerDown} onClick={onNavClick} aria-current={active ? "page" : undefined} data-nav-active={active ? "current" : parentActive ? "parent" : undefined} className={linkClass}>{content}</a>
                  ) : (
                    <Link key={item.href} href={item.href} prefetch={false} onMouseEnter={onNavWarm} onFocus={onNavWarm} onPointerDown={onNavPointerDown} onPointerCancel={onNavPointerCancel} onClick={onNavClick} aria-current={active ? "page" : undefined} data-nav-active={active ? "current" : parentActive ? "parent" : undefined} className={linkClass}>{content}</Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="border-t border-brand-ink/10 p-4">
        {canReplay ? (
          <button type="button" data-testid="sidebar-replay-tour" onClick={() => { requestTourReplay(); }} className="mb-3 flex min-h-10 w-full items-center gap-2 rounded-none border border-brand-ink/20 px-3 text-left text-sm font-medium text-brand-ink transition hover:bg-brand-ink/10">
            <span aria-hidden="true">&#9654;</span> Replay tour
          </button>
        ) : null}
        {/* Top-aligned: the settings button sits level with the name however many lines the role and status take. */}
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-none bg-brand-accent text-xs font-semibold text-white">{(profile?.full_name?.trim().split(/\s+/).map((part) => part[0]).join("").slice(0, 2) || profile?.email?.[0] || "").toUpperCase()}</div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{profile?.full_name || profile?.email || ""}</p>
            <span className="label-mono flex flex-wrap items-center gap-x-1.5 text-brand-ink/70"><span>{roleLabel(activeRole)}</span><span className="flex min-w-0 items-center gap-1.5"><ConnectionDot tone={connection.tone} /><span data-testid="drawer-connection">{connection.label}</span></span></span>
          </div>
          <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
            <DialogTrigger asChild><button type="button" className="-mt-2.5 flex size-10 shrink-0 items-center justify-center rounded-none pointer-coarse:-mt-3 pointer-coarse:size-11 text-brand-ink transition hover:bg-brand-ink/10 hover:text-brand-ink" aria-label="Settings"><Settings className="size-[18px]" strokeWidth={1.75} /></button></DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>Account Settings</DialogTitle><DialogDescription>Profile and {PRODUCT.name} preferences.</DialogDescription></DialogHeader>
              <div className="space-y-4 text-sm">
                <div className="rounded-lg border bg-slate-50 p-4"><p className="font-semibold text-slate-950">{profile?.full_name || profile?.email || ""}</p><p className="text-slate-500">{roleLabel(profile?.role)}{company ? `, ${company.name}` : ""}</p><p className="mt-2 text-slate-600">{profile?.email}</p></div>
                <div className="rounded-lg border p-4"><DisplayNameForm /></div>
                <div className="rounded-lg border p-4"><DateFormatSettings /></div>
                {canReplay ? <Button variant="outline" className="min-h-12 w-full" onClick={() => { setSettingsOpen(false); requestTourReplay(); }}>Replay tour</Button> : null}
                {canChooseView ? (
                  <Button variant="outline" className="w-full" onClick={() => { window.location.assign("/select-role"); }}>Choose admin, office, or workshop view</Button>
                ) : profile?.secondary_role ? (
                  <Button variant="outline" className="w-full" onClick={() => setActiveRole(activeRole === profile.role ? profile.secondary_role! : profile.role)}>Switch view to {roleLabel(activeRole === profile.role ? profile.secondary_role : profile.role)}</Button>
                ) : null}
                <form ref={passwordForm} onSubmit={changePassword} className="rounded-lg border p-4">
                  <div className="mb-3 flex items-center gap-2 font-semibold text-slate-950"><Lock className="size-4" />Change password</div>
                  <div className="space-y-3">
                    <Input name="currentPassword" type="password" placeholder="Current password" className="h-11" autoComplete="current-password" />
                    <Input name="password" type="password" placeholder="New password" className="h-11" autoComplete="new-password" />
                    <Input name="confirmPassword" type="password" placeholder="Confirm new password" className="h-11" autoComplete="new-password" />
                    <Button type="submit" className="min-h-11 w-full bg-brand text-brand-ink hover:bg-brand-hover">Update Password</Button>
                  </div>
                </form>
              </div>
            </DialogContent>
          </Dialog>
        </div>
        {canChooseView ? (
          <Button variant="outline" className="mt-3 w-full border-brand-ink/20 bg-transparent text-brand-ink hover:border-brand-ink/35 hover:bg-brand-ink/10" onClick={() => { window.location.assign("/select-role"); }}>Choose view</Button>
        ) : profile?.secondary_role ? (
          <Button variant="outline" className="mt-3 w-full border-brand-ink/20 bg-transparent text-brand-ink hover:border-brand-ink/35 hover:bg-brand-ink/10" onClick={() => setActiveRole(activeRole === profile.role ? profile.secondary_role! : profile.role)}>
            Switch view: {roleLabel(activeRole === profile.role ? profile.secondary_role : profile.role)}
          </Button>
        ) : null}
        <Button variant="ghost" className="mt-1 w-full justify-start text-brand-ink hover:bg-brand-ink/10 hover:text-brand-ink" onClick={signOut}><LogOut className="size-4" /> Log out</Button>
      </div>
      {codeDialog}
    </div>
  );
}

export function Sidebar() {
  return (
    <aside className="fixed inset-y-0 left-0 z-40 hidden w-[248px] flex-col bg-brand desk:flex">
      <SidebarContent />
    </aside>
  );
}
