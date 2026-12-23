/**
 * The Inbox's traffic light: one colour AND words for each e-mail (request by Rhys, 23 Dec 2026). Pure.
 *   green  Replied                       somebody answered it (lib/inbox/replied.ts)
 *   red    Needs a reply / Not delivered a customer is waiting, or an e-mail of ours came back
 *   yellow Have a look                   unsure, not labelled, or supplier paperwork: a person decides; or replies could not be checked
 *   grey   No reply needed               automatic, system, ignored or hidden mail
 * Inputs: the row's label and status, its reply if any, and how far back Outlook's Sent Items were read. Colours come from lib/status-colours.
 * Must not change: the light only describes; it never sends, sorts or hides anything. "Needs a reply" is said only for an e-mail whose replies
 * were really checked.
 */
import type { Reply } from "@/lib/inbox/replied";
import type { InboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import type { StatusColour } from "@/lib/status-colours";

export type InboxLight = { colour: Extract<StatusColour, "green" | "yellow" | "red" | "grey">; words: string };
export type LightFields = { kind: InboxKind | null; sortStatus: "to_sort" | "sorted" | "ignored" | null; hiddenState: "hidden" | "shown" | null; receivedAt: string };

/** The labels where a customer is waiting to hear back. */
const WAITING: ReadonlySet<InboxKind> = new Set<InboxKind>(["rfq", "reply", "customer_po", "acceptance", "chaser", "complaint", "drawing_revision"]);

export function inboxLight(row: LightFields, reply: Reply | null, checkedFrom: string | null): InboxLight {
  if (reply) return { colour: "green", words: "Replied" };
  if (row.hiddenState === "hidden") return { colour: "grey", words: "No reply needed" };
  if (row.kind === "bounce") return { colour: "red", words: "Not delivered" };
  if (row.kind === "auto_reply" || row.kind === "system" || row.sortStatus === "ignored") return { colour: "grey", words: "No reply needed" };
  if (row.kind === null || !WAITING.has(row.kind)) return { colour: "yellow", words: "Have a look" };
  const checked = checkedFrom !== null && Date.parse(row.receivedAt) >= Date.parse(checkedFrom);
  return checked ? { colour: "red", words: "Needs a reply" } : { colour: "yellow", words: "Reply not checked" };
}
