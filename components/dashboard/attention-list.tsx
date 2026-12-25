"use client";

/**
 * BOUNDARY (module 7, Dashboard): the "Needs Checking" card (rules: lib/attention-items).
 * Inputs: the sections as loaded for this view (lib/attention-load), and the dashboard's own items (`extra`). Outputs: the card, each row a link to
 * where it is put right when that page opens for this person.
 * Must not change: it never says all clear while loading, when the list couldn't be read, or when any part of it failed; it never blanks, or is
 * blanked by, the rest of the dashboard.
 */
import { AlertCircle } from "lucide-react";

import { MaybeLink } from "@/components/dashboard/maybe-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ReadyLink } from "@/components/ui/ready-link";
import { attentionState } from "@/lib/attention";
import type { AttentionSection } from "@/lib/attention-items";
import type { DashboardAttentionItem } from "@/lib/dashboard/load-overview";
import type { Loaded } from "@/lib/dashboard/use-loaded";
import { useCanOpen } from "@/lib/use-destinations";

export function AttentionList({ preloaded, extra = [], extraFailed = false, extraLoading = false, wide = false }: { preloaded: Loaded<AttentionSection[]>; extra?: DashboardAttentionItem[]; extraFailed?: boolean; extraLoading?: boolean; wide?: boolean }) {
  const canOpen = useCanOpen();
  const { data: sections, loading, error, retry } = preloaded;
  const total = (sections ?? []).reduce((sum, s) => sum + s.count, 0) + extra.length;
  const anyFailed = extraFailed || (sections ?? []).some((s) => s.failed);
  const state = attentionState(total, anyFailed);
  return (
    <Card className={`shadow-sm ${wide ? "xl:col-span-3" : "xl:col-span-2"}`} data-testid="needs-attention">
      <CardHeader><CardTitle>Needs Checking</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {loading || extraLoading ? <p className="text-sm text-slate-500">Loading...</p> : null}
        {error ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><p>Needs attention couldn&apos;t be loaded. Don&apos;t treat it as all clear.</p><Button variant="outline" onClick={retry}>Retry</Button></div> : null}
        {!loading && !extraLoading && !error && state === "clear" ? <p className="text-sm text-slate-500">Nothing needs checking right now.</p> : null}
        {!loading && !extraLoading && !error && state === "incomplete" && !(sections ?? []).some((s) => s.failed) ? <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Some of this list couldn&apos;t be loaded, so it may be incomplete. Don&apos;t treat it as all clear.</p> : null}
        {extra.map(({ key, title, detail, href }) => (
          <MaybeLink key={key} href={href} allowed={canOpen(href)} className="flex min-h-16 items-start gap-3 rounded-lg border border-slate-200 p-4 transition [a&]:cursor-pointer [a&]:hover:bg-slate-50">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-slate-50"><AlertCircle className="size-5 text-brand" /></div><div className="min-w-0 break-words"><p className="font-semibold text-slate-950">{title}</p><p className="mt-1 text-sm text-slate-500">{detail}</p></div>
          </MaybeLink>
        ))}
        {(sections ?? []).map((sec) => (sec.failed || sec.count > 0) ? (
          <div key={sec.id} data-testid={`attention-${sec.id}`} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-950">{sec.title} {sec.failed ? null : <span data-testid={`attention-count-${sec.id}`} className="ml-1 rounded-none bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">{sec.count}</span>}</h3>
              {!sec.failed && canOpen(sec.href) ? <ReadyLink href={sec.href} className="text-sm font-medium text-brand underline-offset-2 hover:underline">View all<span className="sr-only"> {sec.title}</span></ReadyLink> : null}
            </div>
            {sec.failed ? <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Couldn&apos;t load this list. <button type="button" className="font-medium underline" onClick={retry}>Retry</button></p> : null}
            {sec.items.map((item) => (
              <MaybeLink key={item.key} href={item.href} allowed={canOpen(item.href)} className="block rounded-lg border border-slate-200 p-3 transition [a&]:cursor-pointer [a&]:hover:bg-slate-50">
                <p className="font-medium text-slate-950">{item.title}</p><p className="mt-0.5 text-sm text-slate-500">{item.detail}</p>
              </MaybeLink>
            ))}
            {!sec.failed && sec.count > sec.items.length ? <p className="text-xs text-slate-500">and {sec.count - sec.items.length} more, oldest shown first</p> : null}
          </div>
        ) : null)}
      </CardContent>
    </Card>
  );
}
