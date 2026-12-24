/**
 * BOUNDARY (module 3, RFQ): correcting a saved RFQ and moving it between New, Clarification and Ready.
 * Inputs: the signed-in person's Supabase client (its row rules decide who may), the RFQ's id, and the words typed in the Edit box.
 * Outputs: a fresh read of the RFQ with the quote that speaks for it, the changed fields, and what happened to a save or a move.
 * Must not change: a save only goes through on the exact version that was read (`updated_at` is handed back as the database gave it, never
 * through a Date, which would drop its microseconds). The stage is never written once the RFQ has a quote, or when that can't be checked,
 * and only New, Clarification or Ready is ever written. Nothing is sent and no quote is changed.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { type LinkedQuote, linkedQuotes, rfqStage } from "@/lib/rfq-stage";
import { ValidationError } from "@/lib/validation/schemas";

type Client = Pick<SupabaseClient, "from">;

/** The same choices as the New RFQ form's (tests/unit/rfq-edit.test.ts keeps them the same). */
export type RfqStatus = "new" | "clarification" | "ready";
export const RFQ_STATUSES: ReadonlyArray<{ value: RfqStatus; label: string }> = [
  { value: "new", label: "New" },
  { value: "clarification", label: "Clarification" },
  { value: "ready", label: "Ready" },
];
export const RFQ_MATERIALS = ["Titanium Grade 5", "Aluminium 6082", "Stainless Steel 304", "Stainless Steel 316", "Mild Steel", "Brass C360", "Other"] as const;

export const isRfqStatus = (status: unknown): status is RfqStatus => RFQ_STATUSES.some((option) => option.value === status);
export const rfqStatusLabel = (status: RfqStatus) => RFQ_STATUSES.find((option) => option.value === status)!.label;

/** A stored status as words, for one this version doesn't know ("on_hold" reads "On hold"). */
export const plainStatus = (status: string) => status.replace(/_/g, " ").trim().replace(/^\w/, (first) => first.toUpperCase());

/** May a person move it by hand? Only while it is outstanding, and never out of a status this version doesn't know. */
export const canMoveRfq = (status: string, quote: LinkedQuote | undefined) => rfqStage({ status }, quote) === "outstanding" && isRfqStatus(status);

/** The materials to choose from: one that isn't in the list (an RFQ made from an e-mail holds free text) is added, so saving never loses it. */
export const materialChoices = (stored: string): string[] => (stored && !(RFQ_MATERIALS as readonly string[]).includes(stored) ? [stored, ...RFQ_MATERIALS] : [...RFQ_MATERIALS]);

type StoredRfq = {
  id: string;
  customer: string | null;
  email: string | null;
  phone: string | null;
  description: string | null;
  quantity: number | null;
  material: string | null;
  estimated_value: number | string | null;
  status: string | null;
  notes: string | null;
  updated_at: string;
};
const COLUMNS = "id, customer, email, phone, description, quantity, material, estimated_value, status, notes, updated_at";

export type RfqForm = { customer: string; email: string; phone: string; description: string; quantity: string; material: string; value: string; notes: string; status: string };
export type RfqPatch = Partial<Record<"customer" | "description" | "status", string> & Record<"email" | "phone" | "material" | "notes", string | null> & Record<"quantity" | "estimated_value", number | null>>;

export type RfqToEdit = {
  id: string;
  /** The version read, exactly as the database gave it. */
  updatedAt: string;
  form: RfqForm;
  quote: LinkedQuote | undefined;
  /** False when the quotes couldn't be read: the stage can't be changed then. */
  quoteKnown: boolean;
};

const text = (value: unknown) => (value === null || value === undefined ? "" : String(value));

function toForm(row: StoredRfq): RfqForm {
  return {
    customer: text(row.customer), email: text(row.email), phone: text(row.phone), description: text(row.description), quantity: text(row.quantity),
    material: text(row.material), value: text(row.estimated_value), notes: text(row.notes), status: row.status || "new",
  };
}

async function readRow(client: Client, id: string): Promise<StoredRfq | null> {
  const { data, error } = await client.from("rfqs").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data as StoredRfq | null;
}

/** The quote that speaks for this RFQ now, or none. Throws when it can't be read. */
async function readQuote(client: Client, id: string): Promise<LinkedQuote | undefined> {
  const { data, error } = await client.from("quotes").select("id, quote_ref, status, rfq_id, created_at").eq("rfq_id", id);
  if (error) throw error;
  return linkedQuotes(data ?? []).get(id);
}

/** Reads the RFQ afresh for the Edit box; null when it isn't there any more. */
export async function readRfqToEdit(client: Client, id: string): Promise<RfqToEdit | null> {
  const [row, quote] = await Promise.all([
    readRow(client, id),
    readQuote(client, id).then((found) => ({ found, known: true }), (err: unknown) => { console.error(err); return { found: undefined, known: false }; }),
  ]);
  return row ? { id: String(row.id), updatedAt: row.updated_at, form: toForm(row), quote: quote.found, quoteKnown: quote.known } : null;
}

const MAX_QUANTITY = 2_147_483_647;
const MAX_VALUE = 999_999_999_999.99;

function quantityOf(typed: string): number | null {
  if (!typed.trim()) return null;
  const quantity = Number(typed);
  if (!Number.isInteger(quantity) || quantity < 0) throw new ValidationError("Quantity must be a whole number, 0 or more.");
  if (quantity > MAX_QUANTITY) throw new ValidationError("That quantity is too large.");
  return quantity;
}

function valueOf(typed: string): number | null {
  if (!typed.trim()) return null;
  const value = Number(typed);
  if (!Number.isFinite(value) || value < 0 || Math.abs(value * 100 - Math.round(value * 100)) > 1e-4) throw new ValidationError("Value must be 0 or more, with no more than 2 decimals.");
  if (value > MAX_VALUE) throw new ValidationError("That value is too large.");
  return value;
}

/** Only what was changed, ready to save: a blank optional field is saved as none, never as 0. Throws a ValidationError for the person. */
export function rfqChanges(before: RfqForm, after: RfqForm): RfqPatch {
  if (!after.customer.trim()) throw new ValidationError("Enter the customer.");
  if (!after.description.trim()) throw new ValidationError("Enter the description.");
  const changed = (key: keyof RfqForm) => before[key] !== after[key];
  const patch: RfqPatch = {};
  if (changed("customer")) patch.customer = after.customer.trim();
  if (changed("description")) patch.description = after.description.trim();
  for (const key of ["email", "phone", "material", "notes"] as const) if (changed(key)) patch[key] = after[key].trim() || null;
  if (changed("quantity")) patch.quantity = quantityOf(after.quantity);
  if (changed("value")) patch.estimated_value = valueOf(after.value);
  if (changed("status")) {
    if (!isRfqStatus(before.status) || !isRfqStatus(after.status)) throw new ValidationError("That stage can't be changed here.");
    patch.status = after.status;
  }
  return patch;
}

export type RfqSaveOutcome =
  | { kind: "saved" }
  | { kind: "unchanged" }
  /** Someone else saved it first, or it isn't there any more: nothing was written. */
  | { kind: "clash" }
  /** A quote has been made (or its stage isn't one of the three any more): nothing was written. */
  | { kind: "quoted"; quote: LinkedQuote | undefined }
  /** Whether it has a quote couldn't be read: nothing was written. */
  | { kind: "unchecked" };

/** Said to the person for each outcome that wrote nothing. */
export const RFQ_REFUSED: Record<"clash" | "quoted" | "unchecked", string> = {
  clash: "Someone else has changed this RFQ. Close this and open it again to see their change.",
  quoted: "A quote has been made for this RFQ, so its stage now follows the quote.",
  unchecked: "Couldn't check whether this RFQ has a quote. Nothing was changed.",
};

async function writeRfq(client: Client, rfq: { id: string; updatedAt: string }, patch: RfqPatch): Promise<RfqSaveOutcome> {
  if (!Object.keys(patch).length) return { kind: "unchanged" };
  if (patch.status !== undefined) {
    let quote: LinkedQuote | undefined;
    try {
      quote = await readQuote(client, rfq.id);
    } catch (err) {
      console.error(err);
      return { kind: "unchecked" };
    }
    if (quote) return { kind: "quoted", quote };
  }
  const { data, error } = await client.from("rfqs").update(patch).eq("id", rfq.id).eq("updated_at", rfq.updatedAt).select("id");
  if (error) throw error;
  return data?.length ? { kind: "saved" } : { kind: "clash" };
}

/** Does the RFQ already hold everything in the patch? */
const holds = (row: StoredRfq, patch: RfqPatch) => Object.entries(patch).every(([key, value]) => {
  const stored = row[key as keyof RfqPatch] ?? null;
  return typeof value === "number" ? stored !== null && Number(stored) === value : stored === value;
});

/**
 * Saves the Edit box: only the changed fields, and only if nobody has changed the RFQ since it was read. A save whose answer was lost moved the
 * version on, so the next try finds a newer one: when the RFQ already holds everything typed, that is a save, not someone else's change.
 */
export async function saveRfqEdit(client: Client, rfq: Pick<RfqToEdit, "id" | "updatedAt" | "form">, after: RfqForm): Promise<RfqSaveOutcome> {
  const patch = rfqChanges(rfq.form, after);
  const outcome = await writeRfq(client, rfq, patch);
  if (outcome.kind !== "clash") return outcome;
  const row = await readRow(client, rfq.id);
  return row && holds(row, patch) ? { kind: "saved" } : outcome;
}

/** Moves an outstanding RFQ to New, Clarification or Ready, from a fresh read. No e-mail is sent or logged. */
export async function moveRfq(client: Client, id: string, to: RfqStatus): Promise<RfqSaveOutcome> {
  const row = await readRow(client, id);
  if (!row) return { kind: "clash" };
  const from = row.status || "new";
  if (from === to) return { kind: "unchanged" };
  if (!isRfqStatus(from)) return from === "quoted" ? { kind: "quoted", quote: undefined } : { kind: "clash" };
  return writeRfq(client, { id: String(row.id), updatedAt: row.updated_at }, { status: to });
}
