/**
 * BOUNDARY (module 3, RFQ): the company's own wording of the clarification e-mail (Settings > Email templates).
 * Inputs: whether the RFQ list is in, so this read never holds the list up. Output: a function that gives the wording, or null for the default
 * one (none saved, 106 not applied, or not in within WORDING_WAIT_MS); it waits that long at most when Clarify is pressed before the read is in.
 * Must not change: the box isn't opened with the default wording while there is still time for the company's own to come; it is read once per
 * visit, and an answer that came after the wait is used from the next press on.
 */
import { useCallback, useEffect, useRef } from "react";

import type { TemplateText } from "@/lib/email/templates/defaults";
import { loadTemplateOverride } from "@/lib/email/templates/store";
import { supabase } from "@/lib/supabase";

/** The longest a press of Clarify waits for the company's own wording. */
export const WORDING_WAIT_MS = 2_500;

export function useClarifyTemplate(listIsIn: boolean): () => Promise<TemplateText | null> {
  const reading = useRef<Promise<TemplateText | null> | null>(null);
  const read = useCallback(() => (reading.current ??= loadTemplateOverride(supabase, "rfq_clarify")), []);
  useEffect(() => { if (listIsIn) void read(); }, [listIsIn, read]);
  return useCallback(() => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), WORDING_WAIT_MS);
    read().then(resolve, reject).finally(() => clearTimeout(timer));
  }), [read]);
}
