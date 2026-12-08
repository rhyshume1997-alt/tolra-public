/**
 * E-mail attachments in Tolra (plan "email to invoice", PR 6): plain rules shared by the server routes and the panel. No I/O.
 * INPUTS: a file's first bytes, its name and its declared type. OUTPUTS: what the bytes really are, a safe storage name, whether the file
 * may be stored in Tolra's quote attachments / job drawings (both buckets accept PDF, PNG, JPEG and WebP up to 20 MB only), and how it
 * is served on Open. The type always comes from the bytes, never from the sender's declared type or file name.
 * MUST NOT CHANGE: an unknown type is always served as a download (never inline), so a sent HTML or script file can't run in Tolra.
 */

/** What Tolra's quote-attachments and job-drawings buckets accept (migration 006), and their size cap. */
export const STORABLE_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
export type StorableType = (typeof STORABLE_TYPES)[number];
export const MAX_STORED_BYTES = 20 * 1024 * 1024;

const starts = (bytes: Uint8Array, sig: number[], at = 0) => bytes.length >= at + sig.length && sig.every((b, i) => bytes[at + i] === b);

/** The file's real type from its first bytes: one of the storable types, or null for anything else. */
export function sniffType(bytes: Uint8Array): StorableType | null {
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(bytes, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp"; // RIFF....WEBP
  return null;
}

/**
 * A name safe for a storage path: letters, digits and . - _ ( ) space kept, the rest "_", at most 120 characters (the end is kept, with
 * the extension), never empty, never starting with a dot or space and never only dots: ". .." is no longer "..", which would make the
 * key org/QUO-x/.. (Neon on #767). The cut comes first, then the strip, so a cut can't leave dots at the front.
 */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/]/g, "_").replace(/[^\w.\- ()]+/g, "_").slice(-120).replace(/^[.\s]+/, "").trim();
  return /^\.*$/.test(cleaned) ? "attachment" : cleaned;
}

/** Text with any lone surrogate (a cut through an emoji, or bad input) made U+FFFD, so encodeURIComponent never throws on it. */
const wellFormed = (text: string) => text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");

/** A name that looks storable from its extension alone (for the list, before any bytes are read). The bytes decide at attach time. */
export function looksStorable(name: string, size: number): boolean {
  return /\.(pdf|png|jpe?g|webp)$/i.test(name.trim()) && size > 0 && size <= MAX_STORED_BYTES;
}

/** Why this file can't be stored in Tolra, in plain words, or null when it can. */
export function storeRefusal(type: StorableType | null, size: number, name: string): string | null {
  if (!type) return `${name}: only PDF, PNG, JPEG or WebP files can be kept in Tolra. Use Open to download it.`;
  if (size > MAX_STORED_BYTES) return `${name}: files kept in Tolra must be 20 MB or smaller. Use Open to download it.`;
  return null;
}

/** RFC 6266 Content-Disposition: inline only for a sniffed PDF or image, a download for everything else. */
export function contentDisposition(name: string, inline: boolean): string {
  const ascii = safeFileName(name).replace(/"/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(wellFormed(name.slice(0, 200)))}`;
}

/** The headers an opened attachment is served with: sniffed type (or a plain download), no caching, no sniffing, no scripts. */
export function servedHeaders(name: string, bytes: Uint8Array, length: number | null = bytes.byteLength): Record<string, string> {
  // `bytes` may be only the first bytes of a streamed file (enough to sniff); `length` is then the whole size, or null when unknown.
  const type = sniffType(bytes);
  return {
    "Content-Type": type ?? "application/octet-stream",
    "Content-Disposition": contentDisposition(name, Boolean(type)),
    ...(length === null ? {} : { "Content-Length": String(length) }),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
  };
}

/** Graph attachment ids are base64-like text; anything else is refused before Microsoft is asked. */
export const ATTACHMENT_ID = /^[A-Za-z0-9+/=_-]{1,1024}$/;

/** "1.4 MB" / "12 KB". */
export function formatSize(bytes: number): string {
  if (!bytes) return "";
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
