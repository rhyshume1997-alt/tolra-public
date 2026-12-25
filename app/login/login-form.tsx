"use client";

/**
 * BOUNDARY (module 1, Sign-in): the sign-in form. Inputs: the company's branding and what the address says (disabled, locked, expired, ended).
 * Outputs: a sign-in through /api/auth/signin, and the first screen of the person who came in.
 * Must not change: an account that is switched off, or whose row is missing or could not be read, goes nowhere and its sign-in ends; the first
 * screen is opened with nothing Next kept for an earlier person in this tab (`keptNothing`), and nothing it kept from before a second step.
 */
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { useManifestLinkSync } from "@/components/company-look/manifest-link-sync";
import { SignIn } from "@/components/ui/sign-in";
import { discardedMessage, takeDiscardedNotice } from "@/lib/offline/store";
import { EXPIRED_NOTICE_COOKIE, LOCK_NOTICE_KEY, accessEndedKeptMessage, forgetLastActive, idleMessage } from "@/lib/session-policy";
import { adoptServerAccessEnded } from "@/lib/offline/access";
import { INVALID_CREDENTIALS_MESSAGE, UNREACHABLE_MESSAGE, classifySignInResponse, isUnreachableError } from "@/lib/auth-errors";
import { supabase } from "@/lib/supabase";
import { beginOpeningCheck } from "@/lib/opening-check";
import { LAST_ORG_KEY, fetchLoginBranding, isOrgSlug, type LoginBranding } from "@/lib/branding";

/**
 * The branding the server rendered (?org, the company subdomain or this device's brand cookie: app/login/page.tsx). Only a device
 * that has no brand cookie yet, has no ?org and remembers a branded link from before the cookie still asks /api/branding in the
 * browser, as before; its next sign-in sets the cookie, and from then on the server renders the brand.
 */
function useLoginBranding(initial: LoginBranding | null, hasOrgParam: boolean) {
  const [branding, setBranding] = useState<LoginBranding | null>(initial);
  useEffect(() => {
    if (initial || hasOrgParam) return;
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(LAST_ORG_KEY); } catch { /* storage blocked */ }
    if (!isOrgSlug(stored)) return;
    let cancelled = false;
    fetchLoginBranding(stored)
      .then((result) => {
        if (cancelled) return;
        setBranding(result);
        if (!result) {
          try { window.localStorage.removeItem(LAST_ORG_KEY); } catch { /* storage blocked */ }
        }
      });
    return () => { cancelled = true; };
  }, [initial, hasOrgParam]);
  return branding;
}

/** Has this tab been anywhere but the sign-in page since its document was loaded? Set for good when the form goes. */
let beenElsewhere = false;

/**
 * True when Next can't hold a page of somebody who used this tab before: the document itself was opened at the sign-in page, and the form has been
 * on the screen ever since. Unsure means false.
 */
function keptNothing(): boolean {
  if (beenElsewhere) return false;
  try {
    const [opened] = window.performance.getEntriesByType("navigation");
    return Boolean(opened) && new URL(opened.name).pathname === "/login";
  } catch {
    return false;
  }
}

export function LoginForm({ initialBranding, syncInstalledApp = false }: { initialBranding: LoginBranding | null; syncInstalledApp?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const disabled = searchParams.get("disabled") === "1";
  const branding = useLoginBranding(initialBranding, Boolean(searchParams.get("org")?.trim()));
  // Installed-app branding (module 13): the install manifest and icons follow the company this page shows. Off unless the server flag is on.
  useManifestLinkSync(syncInstalledApp, branding?.slug ?? null);
  const [error, setError] = useState<string | null>(disabled ? "Your account has been disabled" : null);
  const [messageType, setMessageType] = useState<"error" | "success">("error");
  const [canRetry, setCanRetry] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);

  useEffect(() => () => { beenElsewhere = true; }, []);

  // A new sign-in starts its own idle clock; the previous one's last-use time must not lock it at once.
  useEffect(() => { forgetLastActive(); }, []);

  // The middleware may have refused a disabled account and marked access ended on this device (lib/offline/access.ts), possibly
  // on a request this page never saw: every other open tab is told through the storage mark and locks now, keeping its queued
  // work. This only ever suspends; a fresh server confirmation is the only thing that clears the mark.
  useEffect(() => { adoptServerAccessEnded(); }, []);

  // Access ended (lib/use-user.ts endAccess): say how many offline changes were not sent and are kept on this device (B23).
  useEffect(() => {
    if (!disabled) return;
    let kept = 0;
    try {
      const notice = JSON.parse(window.localStorage.getItem(LOCK_NOTICE_KEY) || "null") as { reason?: string; pending?: number } | null;
      if (notice?.reason !== "disabled") return;
      kept = Number(notice.pending) || 0;
      window.localStorage.removeItem(LOCK_NOTICE_KEY);
    } catch { return; /* storage blocked: the plain message */ }
    if (kept > 0) setError(`Your account has been disabled.${accessEndedKeptMessage(kept)}`);
  }, [disabled]);

  // This device locked or expired the sign-in after the idle limit (lib/session-policy.ts): say why, and that offline changes were kept.
  const idleParam = searchParams.get("locked") === "1" ? "locked" : searchParams.get("expired") === "1" ? "expired" : searchParams.get("ended") === "1" ? "ended" : null;
  useEffect(() => {
    if (!idleParam) return;
    let pending = 0;
    try {
      const notice = JSON.parse(window.localStorage.getItem(LOCK_NOTICE_KEY) || "null") as { pending?: number } | null;
      pending = Number(notice?.pending) || 0;
      window.localStorage.removeItem(LOCK_NOTICE_KEY);
    } catch { /* storage blocked: the plain message */ }
    setMessageType("success");
    setError(idleMessage(idleParam, pending));
    // The message is on screen: the middleware's "expired" notice has done its job.
    document.cookie = `${EXPIRED_NOTICE_COOKIE}=; Max-Age=0; path=/`;
  }, [idleParam]);

  // Unsynced offline changes a sign-out or ended session removed from this device: said once, never silent.
  useEffect(() => {
    const discarded = takeDiscardedNotice();
    if (discarded) setError((current) => `${current ? `${current}. ` : ""}${discardedMessage(discarded, "")}`);
  }, []);

  /**
   * The first screen. The choice of view is asked for once when nothing can have been kept for someone else, and otherwise asked for again. The dashboard
   * is always asked for again: the middleware may answer it with the step for a code or a new password, which end by opening the dashboard; Next must not
   * have kept that answer, or the person would be sent back to the step they have just finished.
   */
  function open(screen: "/select-role" | "/dashboard") {
    const fresh = screen === "/select-role" && keptNothing();
    router.replace(screen);
    if (!fresh) router.refresh();
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setCanRetry(false);
    setMessageType("error");
    setLoading(true);

    const form = new FormData(event.currentTarget);
    const identifier = String(form.get("identifier") || "").trim();
    const password = String(form.get("password") || "");

    try {
      if (!supabase) throw new Error("Sign-in isn't available right now. Please contact support.");
      // The server resolves a username to its e-mail and signs in there (sets the session cookies); the browser
      // never sees whether a username or e-mail exists.
      let response: Response;
      try {
        response = await fetch("/api/auth/signin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ identifier, password }) });
      } catch {
        throw new Error("unreachable");
      }
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; opens?: string };
      if (!response.ok || !result.ok) {
        const failure = classifySignInResponse(response.status, result.error);
        throw new Error(failure.kind === "too_many" ? failure.message : failure.kind === "unreachable" ? "unreachable" : "invalid");
      }
      // The server has read the person's own row, as them, and it lets them in. Their full check starts now, beside the page it is for
      // (lib/opening-check.ts): nothing of it is used until that page has all of it.
      if (result.opens === "/select-role" || result.opens === "/dashboard") {
        void beginOpeningCheck();
        open(result.opens);
        return;
      }
      const { data, error: userError } = await supabase.auth.getUser();
      // The server said the sign-in worked, so no user (or any error) here is a session/service failure, never "wrong password".
      const userId = data.user?.id;
      if (userError || !userId) {
        console.error(userError ?? "sign-in succeeded but getUser returned no user");
        throw new Error("unreachable");
      }

      // One read of the person's own row answers both questions below: may they come in, and do they have a view to choose.
      const { data: profile, error: profileError, status: profileStatus } = await supabase
        .from("user_profiles")
        .select("id, active, role, secondary_role")
        .eq("id", userId)
        .maybeSingle();

      // An unread row stops here, so nobody is ever sent on with an unknown role.
      if (profileError || !profile) {
        console.error(profileError);
        await supabase.auth.signOut().catch(() => undefined);
        // Any failed lookup (an error object, or a 0 / 5xx HTTP status that PostgREST reports apart from the error body) is
        // retryable; only a successful lookup that returns no profile means "contact your administrator".
        if (profileError || profileStatus === 0 || profileStatus >= 500 || isUnreachableError(profileError)) throw new Error("unreachable");
        throw new Error("We couldn't load your account. Contact your administrator.");
      }

      if (profile.active === false) {
        await supabase.auth.signOut();
        setError("Your account has been disabled");
        return;
      }

      const shouldChooseRole = profile.role === "admin" || Boolean(profile.secondary_role);
      open(shouldChooseRole ? "/select-role" : "/dashboard");
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message !== "invalid" && message !== "unreachable") console.error(err);
      // A thrown fetch from anywhere above (e.g. the browser's own auth call) is also "can't reach", not "wrong password".
      if (message === "unreachable" || isUnreachableError(err)) {
        setError(UNREACHABLE_MESSAGE);
        setCanRetry(true);
      } else {
        setError(message.startsWith("We couldn't") || message.startsWith("Sign-in isn't") || message.startsWith("Too many") ? message : INVALID_CREDENTIALS_MESSAGE);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleResetPassword(identifier: string) {
    setError(null);
    setMessageType("error");
    const trimmed = identifier.trim();
    if (!trimmed) {
      setError("Enter your username or email address, then choose \"Forgot password?\".");
      return;
    }

    setResetLoading(true);
    try {
      const response = await fetch("/api/auth/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ identifier: trimmed }) });
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error || "Couldn't send the password reset email. Try again.");
      setMessageType("success");
      setError(result.message || "If that account exists, we've sent a password reset email to its address.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the password reset email. Try again.");
    } finally {
      setResetLoading(false);
    }
  }

  return <SignIn onSubmit={handleSubmit} onResetPassword={handleResetPassword} error={error} canRetry={canRetry} messageType={messageType} loading={loading} resetLoading={resetLoading} branding={branding} />;
}
