/**
 * BOUNDARY (Needs Approval): the page's four answers (lib/approval-load.ts), begun at the tap or refresh that opens it (lib/early-read.ts).
 * Inputs: none. Outputs: `earlyRead` for lib/early-read-pages.ts; `takeApprovals`: those answers for this visit, or null: the page then asks by itself.
 * Must not change: the same askApprovals as the page's, with its own guard: a list read while a change was saved is read again, never handed over; a
 * read that was stopped asks nothing more. Reads only: nothing here approves, sends or keeps anything.
 */
import { type ApprovalAnswers, askApprovals } from "@/lib/approval-load";
import { takePageRead } from "@/lib/confirmed-reads";
import { stoppable } from "@/lib/dashboard/queries";
import type { EarlyAsk, PageRead } from "@/lib/early-read";
import { supabase } from "@/lib/supabase";

const PATH = "/approval";
const QUESTION = "every draft waiting";
type ApprovalAsk = EarlyAsk & { asked: ApprovalAnswers };

export const earlyRead: PageRead<ApprovalAsk> = {
  question: () => (supabase ? QUESTION : null),
  ask: (_visit, signal) => {
    const asked = askApprovals(stoppable(supabase!, signal));
    return { answer: asked.list, asked };
  },
};

export const takeApprovals = (owner: string | null): ApprovalAnswers | null => takePageRead<ApprovalAsk>(PATH, owner, QUESTION)?.asked ?? null;
