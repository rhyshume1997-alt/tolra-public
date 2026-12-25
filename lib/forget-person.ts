"use client";

/**
 * BOUNDARY (module 7, Shell): what this tab holds in memory of the person signed in, and of their company, goes when the screens that need a
 * signed-in person close, so whoever signs in next in the same tab starts from nothing.
 * Inputs: the address the tab has gone to. Outputs: `forgetPerson` (empties everything at once) and `useForgetPersonOnClosing` (does so when the
 * calling frame closes, with Next's own kept pages).
 * Must not change:
 * - both signed-in frames use it: the dashboard's (components/dashboard-shell.tsx) and the view choice's (app/select-role/layout.tsx);
 * - a file that keeps something of a person or a company in memory has it emptied here: a list hands its function to lib/kept-lists, the rest is
 *   named below. An answer still on its way when this runs is never used afterwards: each of these files drops it by itself;
 * - it touches memory only, and nothing a person has entered: changes waiting to be sent, and whose they are, stay with lib/offline.
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { resetCompanyProfile } from "@/lib/company";
import { invalidateConfirmedUser } from "@/lib/confirmed-user";
import { resetEmailProviderConnected } from "@/lib/email/provider-connected";
import { forgetKeptLists } from "@/lib/kept-lists";
import { resetOrgSettings } from "@/lib/org-settings";
import { setPageCompany } from "@/lib/page-company";

export function forgetPerson(): void {
  invalidateConfirmedUser();
  forgetKeptLists();
  resetCompanyProfile();
  resetOrgSettings();
  resetEmailProviderConnected();
  setPageCompany(null);
}

/**
 * Signing out and a company switch load the app afresh, which empties the memory. This covers the ways out that don't: a page answered with "sign
 * in", "set up two-step sign-in" or "choose a password" opens that screen inside the same document, whatever follows the address (?expired=1,
 * ?disabled=1). Next's kept pages go as well: they hold the same answer, which would send the person straight back to that screen once they are
 * done with it, and Back asks the server again. `carriesOnAt`: the one address where the same person carries straight on, so nothing goes.
 */
export function useForgetPersonOnClosing(carriesOnAt?: string): void {
  const router = useRouter();
  useEffect(() => () => {
    if (window.location.pathname === carriesOnAt) return;
    forgetPerson();
    router.refresh();
  }, [router, carriesOnAt]);
}
