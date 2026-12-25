/**
 * BOUNDARY (module 1, Sign-in): the view last worked in on this device, by itself, so that it can be read before the rest of the sign-in code is here.
 * Inputs: this browser's storage. Outputs: `ROLE_KEY`, the name it is kept under; `readStoredRole`.
 * Must not change: a hint only: a load of the person checks it against their own roles (lib/use-user.ts), which is also the only file that writes
 * it. No imports but types here.
 */
import type { UserRole } from "@/types";

export const ROLE_KEY = "active-role";

/** The view last worked in on this device. A hint only: a load checks it against the person's own roles. */
export function readStoredRole(): UserRole | null {
  try {
    return window.localStorage.getItem(ROLE_KEY) as UserRole | null;
  } catch {
    return null;
  }
}
