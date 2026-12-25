/**
 * BOUNDARY (module 1, Sign-in): the sign-in cookies of a sign-in the idle lock has ended (lib/use-idle-sign-out.ts).
 * Inputs: this browser's cookies. Outputs: `signInsOnDevice`: which sign-ins the cookies hold now; `clearEndedSignIns`: takes those off the device.
 * Must not change:
 * - a refreshed token belongs to the same sign-in (the server keeps its session_id), so cookies written back by a refresh that was still on its
 *   way when the device locked are taken off;
 * - a sign-in made after the lock, in any tab, has another session_id and is never touched;
 * - cookies that can't be read are taken off: the lock wins when there is doubt;
 * - what is read here only tells sign-ins on this device apart. It is never proof of who anyone is, and it is not kept or sent anywhere.
 */
const AUTH_COOKIE = /^(sb-.+-auth-token)(?:\.(\d+))?$/;

type StoredSignIn = { names: string[]; id: string | null };

function decodeBase64Url(text: string): string {
  return atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "="));
}

/** The session_id in a stored session, as the auth library writes it (JSON, or "base64-" and the JSON in base64url). Null when it can't be read. */
function signInId(stored: string): string | null {
  try {
    const session = JSON.parse(stored.startsWith("base64-") ? decodeBase64Url(stored.slice(7)) : decodeURIComponent(stored)) as { access_token: string };
    const id = (JSON.parse(decodeBase64Url(session.access_token.split(".")[1])) as { session_id?: unknown }).session_id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/**
 * The sb-<project>-auth-token cookies, each with its .0/.1 pieces joined. As in the library, the plain name is read first,
 * and the pieces in order up to the first one missing: a piece left over after a gap must not make a sign-in unreadable.
 */
function storedSignIns(): StoredSignIn[] {
  const found = new Map<string, { names: string[]; plain: string; pieces: string[] }>();
  for (const part of document.cookie.split(";")) {
    const at = part.indexOf("=");
    const name = part.slice(0, at === -1 ? undefined : at).trim();
    const match = AUTH_COOKIE.exec(name);
    if (!match) continue;
    const entry = found.get(match[1]) ?? { names: [], plain: "", pieces: [] };
    const value = at === -1 ? "" : part.slice(at + 1).trim();
    entry.names.push(name);
    if (match[2] === undefined) entry.plain = value;
    else entry.pieces[Number(match[2])] = value;
    found.set(match[1], entry);
  }
  return [...found.values()].map(({ names, plain, pieces }) => {
    let joined = "";
    for (let i = 0; pieces[i]; i += 1) joined += pieces[i];
    return { names, id: signInId(plain || joined) };
  });
}

/** The sign-ins this device's cookies hold now. */
export function signInsOnDevice(): string[] {
  return storedSignIns().flatMap(({ id }) => (id === null ? [] : [id]));
}

/** Takes the cookies of the ended sign-ins off this device, and any that can't be read. A sign-in that is not in `ended` stays. */
export function clearEndedSignIns(ended: ReadonlySet<string>) {
  for (const { names, id } of storedSignIns()) {
    if (id !== null && !ended.has(id)) continue;
    for (const name of names) document.cookie = `${name}=; Max-Age=0; path=/`;
  }
}
