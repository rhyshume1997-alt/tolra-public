/**
 * BOUNDARY (Module J — Document templates): Pure browser-capability check deciding whether an inline
 * `<iframe src="blob:...">` can display an `application/pdf` document.
 *
 * Inputs: optional navigator-like object (defaults to global `navigator`).
 * Outputs: `false` on iOS/iPadOS Safari, Android mobile browsers, or browsers with `pdfViewerEnabled === false`
 * (where inline PDF iframes render an empty blank rectangle); `true` on desktop browsers and non-browser/jsdom environments.
 * Must not change: pure, no side effects, no network calls.
 */
export type NavigatorLike = {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  pdfViewerEnabled?: boolean;
};

export function canDisplayInlinePdf(nav?: NavigatorLike): boolean {
  const n = nav ?? (typeof navigator !== "undefined" ? (navigator as NavigatorLike) : undefined);
  if (!n) return true;
  if (n.pdfViewerEnabled === false) return false;
  const ua = n.userAgent ?? "";
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return false;
  // iPadOS Safari identifies as MacIntel with multi-touch support and also renders blank PDF blob iframes.
  if (n.platform === "MacIntel" && (n.maxTouchPoints ?? 0) > 1) return false;
  return true;
}
