/**
 * BOUNDARY (Purchase orders, Track F p193). Route /purchase-orders/bills inside the dashboard shell (middleware limits /purchase-orders by role).
 * Input: none (the screen reads its own query: ?po, ?email, ?attachment). Output: the supplier bills screen, behind the supplier-bills:on switch.
 * Must not change: this file only mounts the screen; every rule lives in lib/supplier-bills and the database.
 */
import type { Metadata } from "next";

import { SupplierBillsScreen } from "@/components/supplier-bills/supplier-bills-screen";

export const metadata: Metadata = { title: "Supplier bills" };

export default function SupplierBillsPage() {
  return <SupplierBillsScreen />;
}
