"use client";

/**
 * BOUNDARY (module 7, Shell): a page change that ended on the page already open, where only what follows the "?" in the address is new. The top bar
 * itself sees every other arrival. Inputs: the address. Outputs: the page is no longer on its way (lib/nav-pending), and, when the server sent the
 * person here because an admin has hidden the page they asked for (`blocked=1`, middleware.ts), the message that says so.
 * Must not change: it draws nothing and opens nothing; `blocked` is taken out of the address, so the message shows once and the next one is seen.
 */
import { useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { toast } from "sonner";

import { endNavigation } from "@/lib/nav-pending";

export function NavArrival() {
  const query = useSearchParams().toString();
  useEffect(() => {
    endNavigation();
    const url = new URL(window.location.href);
    if (url.searchParams.get("blocked") !== "1") return;
    // Next tick: this effect can run before the root layout's <Toaster> has subscribed.
    setTimeout(() => toast.info("You don't have access to that page. Ask your administrator if you need it."), 0);
    url.searchParams.delete("blocked");
    window.history.replaceState(null, "", url.pathname + url.search);
  }, [query]);
  return null;
}
