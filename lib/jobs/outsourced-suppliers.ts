/**
 * The supplier picker's data for outsourced jobs (Jobs, module 2; proposal p177): reads the company's existing suppliers and, for admin and
 * office only, adds a typed name as a new supplier. It owns no supplier rules and no SQL: the list comes from, and the new supplier is saved
 * by, the existing Suppliers functions (lib/supabase-business.ts fetchSuppliersFromSupabase / saveSupplierToSupabase, passed in as `api`),
 * so the suppliers table's own row rules, 082 status guard and in-use guard apply unchanged.
 *
 * Inputs: the Suppliers functions (injected) and the typed name. Outputs: PickerSupplier lists and a create result, never a throw.
 * Never a duplicate: the list is read again just before saving and a name that is already there (case, spaces ignored) is used, not added.
 * Must not change: it never edits or deletes a supplier, and never sends anything but a name (no e-mail, no status).
 */
import { addSupplierOffer, canCreateSupplier, cleanSupplierName, findSupplierByName, SUPPLIER_NAME_MAX, type PickerSupplier } from "@/lib/jobs/outsourced-state";
import type { Loaded } from "@/lib/jobs/outsourced-store";

export type SupplierLike = { id?: string; name: string; supplierStatus?: string };
export type SuppliersApi = {
  list: () => Promise<SupplierLike[]>;
  create: (input: { name: string; email: string }) => Promise<SupplierLike>;
};

export const SUPPLIERS_READ_ERROR = "The suppliers can't be read right now.";

function toPicker(rows: readonly SupplierLike[]): PickerSupplier[] {
  return rows.filter((s): s is SupplierLike & { id: string } => typeof s.id === "string" && Boolean(s.id) && Boolean(s.name?.trim()))
    .map((s) => ({ id: s.id, name: cleanSupplierName(s.name), blocked: s.supplierStatus === "blocked" }));
}

/** The company's suppliers for the picker. A failed read is an error with Retry, never an empty list (an empty picker would invite a duplicate). */
export async function loadPickerSuppliers(api: SuppliersApi): Promise<Loaded<PickerSupplier[]>> {
  try {
    return { status: "ready", value: toPicker(await api.list()) };
  } catch {
    return { status: "error", message: SUPPLIERS_READ_ERROR };
  }
}

export type CreateSupplierResult = { ok: true; supplier: PickerSupplier; created: boolean } | { ok: false; message: string };

/** Adds `raw` as a new supplier (admin and office only), or returns the supplier that already has that name. */
export async function createSupplierOnce(api: SuppliersApi, raw: string, role: string | null | undefined): Promise<CreateSupplierResult> {
  const name = cleanSupplierName(raw);
  if (!name) return { ok: false, message: "Type the supplier's name." };
  if (name.length > SUPPLIER_NAME_MAX) return { ok: false, message: `A supplier's name can be at most ${SUPPLIER_NAME_MAX} characters.` };
  let fresh: PickerSupplier[];
  try {
    fresh = toPicker(await api.list());
  } catch {
    return { ok: false, message: SUPPLIERS_READ_ERROR };
  }
  const offer = addSupplierOffer(name, fresh, role);
  if (offer.kind === "exists") return { ok: true, supplier: offer.supplier, created: false };
  if (offer.kind !== "offer" || !canCreateSupplier(role)) return { ok: false, message: "Only admin and office can add a supplier." };
  try {
    const saved = await api.create({ name: offer.name, email: "" });
    if (!saved.id) return { ok: false, message: "The supplier was added, but couldn't be selected. Reopen the list and choose it." };
    return { ok: true, supplier: { id: saved.id, name: cleanSupplierName(saved.name) || offer.name, blocked: false }, created: true };
  } catch {
    // The save may have gone through before the connection dropped: look once more before reporting, and use the name if it is there.
    try {
      const again = findSupplierByName(toPicker(await api.list()), offer.name);
      if (again) return { ok: true, supplier: again, created: false };
    } catch {
      /* fall through */
    }
    return { ok: false, message: "Couldn't add the supplier. Nothing was changed." };
  }
}
