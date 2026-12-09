/**
 * HighlightedText: display-only highlighting of key words and references in a piece of text.
 * Props:
 *   text: string                                   the text to show (rendered by React, so it is escaped; never HTML).
 *   resolveHref?: (ref: string, refType: "quote" | "job" | "invoice" | "po" | "delivery_note") => string | null | undefined
 *       optional; maps a reference (e.g. "QUO-1042") to an EXISTING route. A link is made only when it returns a string;
 *       without it, or when it returns null, references are highlighted but not linked. No queries are made here.
 *   className?: string                             optional class on the wrapping span.
 * Light and dark styles use the existing slate/amber/sky classes with dark: variants.
 */
import Link from "next/link";
import { highlightSegments } from "@/lib/inbox/highlight";

export type HighlightedTextProps = {
  text: string;
  resolveHref?: (ref: string, refType: "quote" | "job" | "invoice" | "po" | "delivery_note") => string | null | undefined;
  className?: string;
};

const WORD = "rounded-sm bg-amber-100 px-0.5 font-medium text-amber-900 dark:bg-amber-400/20 dark:text-amber-200";
const REF = "rounded-sm bg-sky-100 px-0.5 font-medium text-sky-900 dark:bg-sky-400/20 dark:text-sky-200";

export function HighlightedText({ text, resolveHref, className }: HighlightedTextProps) {
  return (
    <span className={className}>
      {highlightSegments(text).map((seg, i) => {
        if (seg.kind === "plain") return seg.text;
        if (seg.kind === "word") return <mark key={i} className={WORD} data-highlight="word">{seg.text}</mark>;
        const href = resolveHref && seg.refType ? resolveHref(seg.text, seg.refType) : null;
        return href
          ? <Link key={i} href={href} className={`${REF} underline`} data-highlight="ref">{seg.text}</Link>
          : <mark key={i} className={REF} data-highlight="ref">{seg.text}</mark>;
      })}
    </span>
  );
}
