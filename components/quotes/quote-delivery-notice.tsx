"use client";

/**
 * On a quote's detail: when the latest e-mail Tolra sent for this quote came back undeliverable (the inbox matched the bounce, p184), say so
 * plainly, because the quote's status still reads Sent. Reads only; it changes no status and sends nothing. Hidden when nothing bounced or
 * p184 isn't applied.
 */
import { useEffect, useState } from "react";

import { fmtDate } from "@/lib/dates";
import { supabase } from "@/lib/supabase";

export function QuoteDeliveryNotice({ quoteId }: { quoteId: string }) {
  const [bad, setBad] = useState<{ when: string; reason: string } | null>(null);
  useEffect(() => {
    setBad(null);
    if (!supabase) return;
    let live = true;
    void supabase.from("email_history").select("drafted_at, status, delivery_status, delivery_reason").eq("related_to_type", "quote").eq("related_to_id", quoteId)
      .eq("status", "sent_via_system").order("drafted_at", { ascending: false }).limit(1)
      .then(({ data, error }) => {
        const row = !error && data?.[0] as { drafted_at?: string; delivery_status?: string | null; delivery_reason?: string | null } | undefined;
        if (live && row && row.delivery_status === "not_delivered") setBad({ when: String(row.drafted_at ?? ""), reason: String(row.delivery_reason ?? "") });
      });
    return () => { live = false; };
  }, [quoteId]);
  if (!bad) return null;
  return (
    <div role="alert" data-testid="quote-not-delivered" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
      <p className="font-semibold">The last e-mail sent for this quote was not delivered{bad.when ? ` (${fmtDate(bad.when)})` : ""}.</p>
      <p>{bad.reason ? `${bad.reason}. ` : ""}The customer may not have it, even though the quote still says Sent. Check the address and send it again, or phone them. If it is delivered later, clear the mark in the Inbox.</p>
    </div>
  );
}
