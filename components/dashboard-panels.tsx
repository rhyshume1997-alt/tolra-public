/**
 * BOUNDARY (module 7, Dashboard): the panel, the traffic-light dot and the bars drawn without the charts library.
 * Inputs: figures already worked out, and the words beside them. Outputs: markup only. Must not change: no data reads and no recharts here, so a page
 * that only needs a panel never downloads the charts (components/dashboard-charts); every light keeps its word for people who can't see its colour.
 */
import { ReadyLink } from "@/components/ui/ready-link";
import type { Light } from "@/lib/dashboard-analytics";
import { gbp } from "@/lib/money";
import { COLOUR_TOKENS } from "@/lib/status-colours";
import { cn } from "@/lib/utils";

/** John's traffic lights take their colours from the one status map (lib/status-colours): green, yellow (amber), red and blue. */
export const LIGHT_COLOUR: Record<Light, string> = { green: COLOUR_TOKENS.green.light, amber: COLOUR_TOKENS.yellow.light, red: COLOUR_TOKENS.red.light, blue: COLOUR_TOKENS.blue.light, none: COLOUR_TOKENS.grey.light };
const LIGHT_WORD: Record<Light, string> = { green: "Done", amber: "Watch", red: "Act now", blue: "In progress", none: "" };

export function LightDot({ light, className }: { light: Light; className?: string }) {
  return <span className={cn("inline-block size-2.5 shrink-0", className)} style={{ background: LIGHT_COLOUR[light] }} role={light === "none" ? undefined : "img"} aria-label={LIGHT_WORD[light] || undefined} aria-hidden={light === "none" ? true : undefined} />;
}

/** A flat, square panel: title on the left, one line of context on the right, the chart or list below. */
export function Panel({ title, meta, href, children, className }: { title: string; meta?: React.ReactNode; href?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("flex min-w-0 flex-col border border-line bg-surface", className)}>
      <header className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
        <h2 className="text-[0.95rem] font-semibold text-ink">{href ? <ReadyLink href={href} className="hover:underline">{title}</ReadyLink> : title}</h2>
        {meta ? <span className="text-right text-[0.8125rem] text-muted-foreground tabular-nums">{meta}</span> : null}
      </header>
      <div className="min-h-0 flex-1 px-4 py-3">{children}</div>
    </section>
  );
}

/** One horizontal bar per row, coloured by its traffic light (or a fixed colour), with the figure on the right. */
export function BarList({ rows, format = String, empty }: { rows: Array<{ key: string; label: string; value: number; light?: Light; colour?: string; href?: string }>; format?: (value: number) => string; empty?: string }) {
  const max = Math.max(0, ...rows.map((row) => row.value));
  if (!rows.length || max === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{empty ?? "Nothing to show yet."}</p>;
  return (
    <ul className="divide-y divide-line/70">
      {rows.map((row) => {
        const label = row.href ? <ReadyLink href={row.href} className="hover:underline">{row.label}</ReadyLink> : row.label;
        return (
          <li key={row.key} className="grid grid-cols-[minmax(7rem,11rem)_1fr_auto] items-center gap-3 py-2 text-sm">
            <span className="flex min-w-0 items-center gap-2 text-ink">{row.light ? <LightDot light={row.light} /> : null}<span className="truncate">{label}</span></span>
            <span className="h-3 bg-canvas"><span className="block h-full" style={{ width: `${(row.value / max) * 100}%`, background: row.colour ?? (row.light ? LIGHT_COLOUR[row.light] : "var(--brand)") }} /></span>
            <span className="min-w-12 text-right font-semibold tabular-nums text-ink">{format(row.value)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** One bar split by share (e.g. money owed by age), each part in its traffic-light colour. */
export function SplitBar({ parts }: { parts: Array<{ key: string; label: string; value: number; light: Light }> }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (total <= 0) return <div className="h-6 bg-canvas" aria-label="Nothing owed" role="img" />;
  return (
    <div className="flex h-6" role="img" aria-label={parts.filter((p) => p.value > 0).map((p) => `${p.label} ${gbp(p.value, 0)}`).join(", ")}>
      {parts.filter((part) => part.value > 0).map((part) => <span key={part.key} className="block h-full" style={{ width: `${(part.value / total) * 100}%`, background: LIGHT_COLOUR[part.light] }} />)}
    </div>
  );
}
