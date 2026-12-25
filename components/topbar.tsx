"use client";

/**
 * BOUNDARY (module 7, Shell: the top bar). Inputs: the open page's path, the page on its way (lib/nav-pending), the company, who is signed in.
 * Outputs: the menu button and its drawer (below 1024px), Go back, the page's title, search, status, the bell and Log out. From a tap until the
 * page arrives: that page's title at once, a thin line along the bottom edge and aria-busy.
 * Must not change: the page on the screen is never touched while the next one is on its way; the bell shows only when Needs Approval opens for this
 * person and fetches nothing by itself; the drawer is only ever opened by the person, which is what lets it fetch pages ahead (lib/ready-pages).
 */
import { Suspense, useEffect, useState } from "react";
import { ArrowLeft, Bell, LogOut, Menu } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";

import { GlobalSearch } from "@/components/global-search";
import { NavArrival } from "@/components/nav-arrival";
import { ShellStatusChip } from "@/components/shell-status";
import { Button } from "@/components/ui/button";
import { ReadyLink } from "@/components/ui/ready-link";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { SidebarContent } from "@/components/sidebar";
import { SyncStatus } from "@/components/sync-status";
import { ThemeToggle } from "@/components/theme-toggle";
import { useCanOpen } from "@/lib/use-destinations";
import { useUser } from "@/lib/use-user";
import { useIsWide } from "@/lib/view-mode";
import { isCompanyPending } from "@/lib/brand-pending";
import { useShellCompany } from "@/lib/company";
import { endNavigation, useNavPending } from "@/lib/nav-pending";
import { PRODUCT } from "@/lib/product";
import { cn } from "@/lib/utils";

const pageTitles: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/ai-helper": "AI",
  "/email": "Email & Payment Automation",
  "/inbox": "Inbox",
  "/rfq": "RFQ Control Centre",
  "/quotes": "Quotes",
  "/jobs": "Job Board",
  "/jobs/ncr": "NCR register",
  "/schedule": "Machine Schedule",
  "/time": "Weekly hours",
  "/time/week": "Weekly hours",
  "/time/print": "Print weekly hours: today",
  "/time/week/print": "Print weekly hours: week",
  "/jobs/1/print": "Print Job Sheet",
  "/invoices": "Invoicing",
  "/approval": "Needs Approval",
  "/sales-orders": "Sales Orders",
  "/purchase-orders": "Purchase Orders",
  "/delivery-notes": "Delivery Notes",
  "/customers": "Customers",
  "/suppliers": "Suppliers",
  "/admin/users": "User Management",
  "/admin/compliance": "Security",
  "/admin/activity": "Activity",
  "/admin/data": "Data",
  "/numbers": "Business Finances",
  "/reports": "Reports",
  "/admin/integrations": "Integrations",
  "/admin/iso": "ISO templates",
  "/settings": "Settings",
};

export function Topbar() {
  const pathname = usePathname();
  const router = useRouter();
  const { signOut } = useUser();
  // The drawer (navigation up to 1024px). Closes on navigation, and when the screen grows into the fixed-sidebar layout.
  const [menuOpen, setMenuOpen] = useState(false);
  const wide = useIsWide();
  useEffect(() => { setMenuOpen(false); }, [pathname, wide]);
  const comingPath = useNavPending();
  useEffect(() => { endNavigation(); }, [pathname]);
  const canOpen = useCanOpen();
  // The bell opens the approval queue: shown only when that page opens for this person in this view.
  const canSeeApprovals = canOpen("/approval");
  const { profile: company, loading: companyLoading } = useShellCompany();
  // A page without its own title shows the company, never the product name in its place; a placeholder bar until the company is known.
  const comingTitle = comingPath ? pageTitles[comingPath] : undefined;
  const pending = !comingTitle && !pageTitles[pathname] && isCompanyPending(company, companyLoading);
  const title = comingTitle ?? pageTitles[pathname] ?? company?.name ?? PRODUCT.name;

  return (
    // Phones (below 640px): no gaps and thin side padding, or Go back sits under the search button; beside Go back the title needs 420px,
    // except for the moment it says where a tap is going (it is cut short there, and nothing else moves).
    <header className="sticky top-0 z-30 flex h-16 print:hidden items-center justify-between border-b border-line bg-canvas/85 px-1 sm:px-4 backdrop-blur-md md:px-6 desk:px-10" aria-busy={comingPath ? true : undefined}>
      <div className="flex min-w-0 items-center gap-0 sm:gap-2">
        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="desk:hidden" aria-label="Open menu"><Menu className="size-5" /></Button>
          </SheetTrigger>
          {/* Radix focuses the first focusable thing on open, which is the "Switch organisation" select at the top of the drawer: on a phone that
              looks like the menu button opened the company selector. Focus the drawer itself; the select reacts only to its own taps. */}
          <SheetContent side="left" className="w-[280px] border-0 p-0" showCloseButton onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}>
            <SidebarContent openedByPerson onNavigate={() => setMenuOpen(false)} />
          </SheetContent>
        </Sheet>
        {pathname !== "/dashboard" ? (
          <Button variant="ghost" size="icon" aria-label="Go back" onClick={() => router.back()}>
            <ArrowLeft className="size-[18px]" strokeWidth={1.75} />
          </Button>
        ) : null}
        {pending ? <div data-testid="title-pending" aria-hidden="true" className="h-3 w-28 animate-pulse rounded-none bg-muted-foreground/15" /> : <p className={cn("label-mono truncate text-muted-foreground", pathname !== "/dashboard" && !comingTitle && "max-[419px]:hidden")}>{title}</p>}
      </div>

      <div className="flex shrink-0 items-center gap-0 sm:gap-2">
        <GlobalSearch />
        <SyncStatus />
        <ThemeToggle />
        {canSeeApprovals ? (
          <Button asChild variant="ghost" size="icon" aria-label="Notifications">
            <ReadyLink href="/approval"><Bell className="size-[18px]" strokeWidth={1.75} /></ReadyLink>
          </Button>
        ) : null}
        <ShellStatusChip className="desk:hidden" onOpen={() => setMenuOpen(true)} />
        <Button variant="outline" size="sm" className="hidden desk:inline-flex" onClick={signOut}>
          <LogOut className="size-3.5" /> Log out
        </Button>
        <Button variant="ghost" size="icon" className="desk:hidden" aria-label="Log out" onClick={signOut}><LogOut className="size-[18px]" /></Button>
      </div>
      <Suspense fallback={null}><NavArrival /></Suspense>
      {/* Over the bar's own bottom border, so nothing moves. */}
      {comingPath ? <div data-testid="nav-progress" aria-hidden="true" className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 animate-pulse bg-brand-accent motion-reduce:animate-none" /> : null}
    </header>
  );
}
