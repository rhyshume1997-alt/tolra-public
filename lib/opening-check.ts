"use client";

/**
 * BOUNDARY (module 1, Sign-in): who is here, asked in one go when a signed-in page opens: the auth server's own answer about the person, their
 * profile row, their companies and this session's company and role.
 * Inputs: this device's stored session. Outputs: `beginOpeningCheck`: the four questions go out now, before the page's frame is up;
 * `takeOpeningCheck`: the same questions, handed to the page's one load of the person (lib/use-user.ts), or asked then when none are waiting.
 * Must not change:
 * - nothing here decides or shows anything, and nothing is put on the device: lib/use-user.ts reads the auth server's answer first, then the
 *   profile row, then the session, and applies none of them until all are in and name the same person (`rowsFor`);
 * - every load of the person has its own request to the auth server, never an answer another load has used: a check is handed over once;
 * - a check waits OPENING_CHECK_MS at most, and only for the very same sign-in: another stored session (a new sign-in, a second step passed, a
 *   refreshed token), a sign-out, a company switch or an ended access (lib/confirmed-user.ts invalidate) and it is thrown away and asked again;
 * - rows that belong to anyone but the person the auth server named are thrown away, and asked again for that person.
 */
import type { UserResponse } from "@supabase/supabase-js";

import { organizationSwitchInProgress, sessionEnding } from "@/lib/access-recheck";
import { confirmationEra, confirmedUser, type StoredSignIn } from "@/lib/confirmed-user";
import { supabase } from "@/lib/supabase";

export const OPENING_CHECK_MS = 10_000;
const PROFILE_COLUMNS = "id, email, full_name, role, secondary_role, organization_id, organization, workshop_email, active";

type Answer = { data: unknown; error: unknown };
export type OpeningRows = { profile: Answer; organizations: Answer; session: Answer };
type Asked = { stored: StoredSignIn; user: Promise<UserResponse>; rows: Promise<OpeningRows> | null };

export type OpeningSource = {
  stored: () => Promise<StoredSignIn>;
  /** The auth server's answer for the sign-in being read: asked the moment it is known. */
  user: (signIn: Promise<StoredSignIn>) => Promise<UserResponse>;
  rows: (userId: string) => Promise<OpeningRows>;
  /** Moves on with a sign-out, a company switch and an ended access. */
  era: () => number;
  /** False while the sign-in is ending or the company is being switched: nothing is asked ahead then. */
  allowed: () => boolean;
};
export type OpeningCheck = {
  /** When the questions went out: what they confirm, they confirm as of then. */
  askedAt: number;
  user: Promise<UserResponse>;
  /** The rows of the person the auth server has just named. */
  rowsFor: (userId: string) => Promise<OpeningRows>;
};

const named = (answer: Answer, key: string) => (answer.data as Record<string, unknown> | null)?.[key];
/** Neither answer names somebody else. One that failed names nobody: the page's load reads the failure itself. */
const belongTo = (rows: OpeningRows, userId: string) =>
  (Boolean(rows.profile.error) || named(rows.profile, "id") === userId) && (Boolean(rows.session.error) || named(rows.session, "user_id") === userId);

export function createOpeningCheck(source: OpeningSource, now: () => number = () => Date.now()) {
  let waiting: { at: number; era: number; asked: Promise<Asked> } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function drop(): void {
    waiting = null;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  async function ask(): Promise<Asked> {
    // A device whose sign-in can't be read asks the auth server all the same: its answer is the one that counts.
    const signIn = source.stored().catch(() => null);
    // Asked for before anything else on the page can ask who is here, so whoever does joins this question (lib/confirmed-user.ts).
    const user = source.user(signIn);
    // Whoever takes the check is told of a failure; one nobody takes is nobody's error.
    user.catch(() => {});
    // The auth server's question goes out first, and nothing waits for its answer.
    const stored = await signIn;
    const rows = stored && "userId" in stored ? source.rows(stored.userId) : null;
    rows?.catch(() => {});
    return { stored, user, rows };
  }

  const usable = (held: NonNullable<typeof waiting>) => held.era === source.era() && now() - held.at < OPENING_CHECK_MS && source.allowed();

  /** Sends the questions now, unless some are waiting already. Answers the person this device's session names, for a read made ahead beside it. */
  function begin(): Promise<string | null> {
    if (!source.allowed()) return Promise.resolve(null);
    if (!waiting || !usable(waiting)) {
      drop();
      const asked = ask();
      asked.catch(() => {});
      waiting = { at: now(), era: source.era(), asked };
      timer = setTimeout(drop, OPENING_CHECK_MS);
    }
    return waiting.asked.then(({ stored }) => (stored && "userId" in stored ? stored.userId : null), () => null);
  }

  /** For the one load of the person that is starting now. */
  async function take(): Promise<OpeningCheck> {
    const held = waiting;
    drop();
    let asked: Asked | null = null;
    if (held && usable(held)) {
      asked = await held.asked.catch(() => null);
      const before = asked?.stored;
      const still = before && "userId" in before ? await source.stored().catch(() => null) : null;
      // The sign-in it was asked for must be the one this device holds now.
      if (!still || !("userId" in still) || !before || !("userId" in before) || still.userId !== before.userId || still.accessToken !== before.accessToken || !usable(held)) asked = null;
    }
    const askedAt = asked && held ? held.at : now();
    const { stored, user, rows } = asked ?? (await ask());
    return {
      askedAt,
      user,
      rowsFor: async (userId) => {
        if (rows && stored && "userId" in stored && stored.userId === userId) {
          const early = await rows;
          if (belongTo(early, userId)) return early;
        }
        return source.rows(userId);
      },
    };
  }

  return { begin, take, drop };
}

const shared = createOpeningCheck({
  stored: async () => {
    if (!supabase) return null;
    const { data, error } = await supabase.auth.getSession();
    if (error) return { failed: error };
    return data.session ? { userId: data.session.user.id, accessToken: data.session.access_token } : null;
  },
  user: (signIn) => confirmedUser({ signIn }),
  rows: async (userId) => {
    if (!supabase) throw new Error("Supabase is not configured.");
    const [profile, organizations, session] = await Promise.all([
      supabase.from("user_profiles").select(PROFILE_COLUMNS).eq("id", userId).single(),
      supabase.rpc("my_organizations"),
      supabase.rpc("my_session"),
    ]);
    return { profile, organizations, session };
  },
  era: confirmationEra,
  allowed: () => !sessionEnding.value && !organizationSwitchInProgress(),
});

export const beginOpeningCheck = shared.begin;
export const takeOpeningCheck = shared.take;
