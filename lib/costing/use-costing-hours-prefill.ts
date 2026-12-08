"use client";

/**
 * The Machine Schedule's Book job box, starting its hours from the job's quote costing (setup + cycle x qty, proposal p197). Pulled out of
 * app/(dashboard)/schedule/page.tsx (extract, don't grow). Inputs: the job picked, setHours of the box. Outputs: `fromCosting` (for the label)
 * and the three calls the box makes. Must not change: the person can always change the hours; with the company switch book-from-costing:on off,
 * no costing hours or no p197 the box behaves exactly as before (the worksheet's hours, else blank). Nothing here writes.
 */
import { useRef, useState, type Dispatch, type SetStateAction } from "react";

import { BOOK_FROM_COSTING_ON_MARKER } from "@/lib/costing/book-from-costing-switch";
import { costingHoursByQuote } from "@/lib/costing/booking-hours";
import { databaseHas197 } from "@/lib/db-features";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";

type PickedJob = { id: string; estimatedHours: number | null; quoteId?: string } | undefined;

export function useCostingHoursPrefill(setHours: Dispatch<SetStateAction<string>>) {
  const switchOn = useCompanyUiSwitch(BOOK_FROM_COSTING_ON_MARKER);
  const [fromCosting, setFromCosting] = useState(false);
  const pickedRef = useRef("");
  const editsRef = useRef(0); // how many times the person has changed the hours box themselves

  return {
    fromCosting,
    /** The company switch book-from-costing:on (the hours box takes decimals only when it is on). */
    switchOn,
    /** The label's ending for the Estimated hours box. */
    suffix: (worksheetHours: boolean) => (worksheetHours ? " (setup + run from worksheet)" : fromCosting ? " (setup + cycle × qty from the quote's costing)" : ""),
    /** The person changed the hours themselves. */
    edited: () => { editsRef.current += 1; setFromCosting(false); },
    /** A job was picked. Its own worksheet hours are the caller's; otherwise start from the quote's costing when the switch is on. */
    picked: (job: PickedJob, id: string) => {
      setFromCosting(false);
      pickedRef.current = id;
      if (!switchOn) return; // switch off: nothing here touches the box, exactly as before
      if (job?.estimatedHours != null) return;
      const quoteId = job?.quoteId;
      const editsAtPick = editsRef.current;
      void (async () => {
        // Nothing is cleared or filled until the database is known to have p197: without it the box behaves exactly as before.
        if (!supabase || !(await databaseHas197())) return;
        // An answer that arrives after another job was picked, or after the person typed or emptied the box, is dropped.
        const stillCurrent = () => pickedRef.current === id && editsRef.current === editsAtPick;
        if (!stillCurrent()) return;
        // A different job without hours of its own: drop the last job's figure unless the person typed one.
        if (editsRef.current === 0) setHours("");
        if (!quoteId) return;
        const found = (await costingHoursByQuote(supabase, [quoteId])).get(quoteId);
        if (found === undefined || !stillCurrent()) return;
        let applied = false;
        setHours((current) => { if (current !== "") return current; applied = true; return String(found); });
        if (applied) setFromCosting(true);
      })();
    },
  };
}
