/**
 * BOUNDARY (tests only): makes the benchmark browser trust exactly the one made-up certificate that edge.mjs wrote for localhost.
 * Why: Chromium keeps nothing in its file cache when a certificate has an error, so with the check switched off every page asked again for icons and
 * code that the live site serves from the cache. Input: .state/edge.crt. Output: the launch arguments. No other certificate is accepted.
 */
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export function trustArgs() {
  const cert = new X509Certificate(readFileSync(path.join(import.meta.dirname, ".state", "edge.crt")));
  const spki = cert.publicKey.export({ type: "spki", format: "der" });
  return [`--ignore-certificate-errors-spki-list=${createHash("sha256").update(spki).digest("base64")}`];
}
