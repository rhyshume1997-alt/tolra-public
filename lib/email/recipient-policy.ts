// BOUNDARY: lib/email/recipient-policy.ts. Input: recipient addresses and the environment. Output: whether this deployment may write to them.
// EMAIL_RECIPIENT_DOMAINS (comma separated: "example.com" or "@example.com" allows a domain, "a@example.com" exactly one address). When it
// is set to anything, or the deployment is a Vercel preview, ONLY those recipients are reachable, whatever the deployment type: an empty list on
// a preview refuses everyone. Production leaves it unset and is unchanged. Enforced in checkInput AND inside every provider's send, so a path that
// forgot the check still cannot reach anyone else. Must not change: no recipient outside the list on a restricted deployment.
export function onRecipientAllowlist(address: string, list: string | undefined): boolean {
  const entries = (list || "").split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  const normal = address.trim().toLowerCase();
  const domain = normal.split("@")[1] ?? "";
  return entries.some((entry) => (entry.includes("@") && !entry.startsWith("@") ? entry === normal : entry.replace(/^@/, "") === domain));
}

/** True when this deployment restricts who it writes to (a preview, or EMAIL_RECIPIENT_DOMAINS has any entry). */
export function recipientsRestricted(env: Record<string, string | undefined>): boolean {
  return env.VERCEL_ENV === "preview" || (env.EMAIL_RECIPIENT_DOMAINS ?? "").split(",").some((entry) => entry.trim() !== "");
}

/** The addresses this deployment must not write to (empty when unrestricted or all allowed). */
export function refusedRecipients(addresses: string[], env: Record<string, string | undefined>): string[] {
  if (!recipientsRestricted(env)) return [];
  return addresses.filter((address) => !onRecipientAllowlist(address, env.EMAIL_RECIPIENT_DOMAINS));
}
