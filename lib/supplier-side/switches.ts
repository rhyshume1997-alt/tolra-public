/**
 * The supplier and quality switches (Track F, docs/plans/SUPPLIER_SIDE.md). OFF by default. No database change: each choice is a positive marker
 * in the company's existing organization_settings.hidden_nav list, the same way as lib/jobs/outsourced-switch.ts. Each proposal (p191 onwards)
 * also refuses in the database (42501 hint switch_off) while its marker is missing, so the switch is the real gate, not just the menu.
 *
 * Inputs: the company's hidden_nav list and the signed-in role. Outputs: whether a switch is on, who may switch it, and the hidden_nav change.
 * Must not change: a marker's text (it is stored in a company's settings once used, and the SQL checks the same text), or the default of off.
 * Pure (no React, no browser, no I/O).
 */
import type { UserRole } from "@/types";

export type SupplierSideSwitch = {
  /** Stored in hidden_nav when an admin has switched it on. Absent (the default) means off. */
  marker: string;
  /** The settings row's label. */
  label: string;
  /** One plain sentence under the label. */
  help: string;
};

export const GOODS_IN_ON_MARKER = "goods-in:on";
export const MATERIAL_CERTS_ON_MARKER = "material-certs:on";
export const SUPPLIER_BILLS_ON_MARKER = "supplier-bills:on";
export const SUPPLIER_QUOTES_ON_MARKER = "supplier-quotes:on";
export const COMPLAINTS_ON_MARKER = "complaints:on";

/** Every supplier and quality switch, in the order the Settings card shows them. Later PRs add their own row here. */
export const SUPPLIER_SIDE_SWITCHES: readonly SupplierSideSwitch[] = [
  {
    marker: GOODS_IN_ON_MARKER,
    label: "Goods in",
    help: "Book in a purchase order line by line (part deliveries too) and file the supplier's delivery note on it. Mark received books in everything outstanding.",
  },
  {
    marker: MATERIAL_CERTS_ON_MARKER,
    label: "Material certs",
    help: "File a supplier's material cert on the purchase order line and the job. The cert and heat numbers are suggested from the file name; a person confirms them.",
  },
  {
    marker: SUPPLIER_BILLS_ON_MARKER,
    label: "Supplier bills",
    help: "Enter supplier bills and credit notes, check them against the order and the goods received, and approve them for payment. Nothing is paid or sent to Xero.",
  },
  {
    marker: SUPPLIER_QUOTES_ON_MARKER,
    label: "Supplier quotes",
    help: "Record supplier quotes, compare them side by side and make a draft purchase order from the one you choose. Prices are the supplier's own; nothing is sent to a supplier.",
  },
  {
    marker: COMPLAINTS_ON_MARKER,
    label: "Customer complaints",
    help: "Record a customer's complaint or return against the job, invoice and delivery note, raise an NCR on the job (it shows in the NCR register), and close it with a note. Nothing is sent to the customer.",
  },
];

/** On only when the marker is present. */
export function switchOn(hiddenNav: readonly string[] | null | undefined, marker: string): boolean {
  return Boolean(hiddenNav?.includes(marker));
}

/** Admin only: office, workshop, viewer and anything unknown are refused (Settings is admin-only). */
export function canSwitchSupplierSide(role: UserRole | string | null | undefined): boolean {
  return role === "admin";
}

/** Who may use the supplier and quality screens (the database functions allow exactly these two roles). */
export function canUseSupplierSide(role: UserRole | string | null | undefined): boolean {
  return role === "admin" || role === "office";
}

/** The hidden_nav change that switches one marker on or off (the shape the settings card applies). */
export function supplierSideSwitchChange(marker: string, on: boolean): { add: string[]; remove: string[] } {
  return on ? { add: [marker], remove: [] } : { add: [], remove: [marker] };
}
