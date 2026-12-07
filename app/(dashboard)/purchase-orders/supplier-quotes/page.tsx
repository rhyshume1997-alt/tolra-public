/**
 * BOUNDARY (Purchase orders, Track F p194). Route /purchase-orders/supplier-quotes inside the dashboard shell (middleware limits /purchase-orders by role).
 * Input: none (the screen reads its own query: ?email, ?attachment). Output: the supplier quotes screen, behind the supplier-quotes:on switch.
 * Must not change: this file only mounts the screen; every rule lives in lib/supplier-quotes and the database.
 */
import type { Metadata } from "next";

import { SupplierQuotesScreen } from "@/components/supplier-quotes/supplier-quotes-screen";

export const metadata: Metadata = { title: "Supplier quotes" };

export default function SupplierQuotesPage() {
  return <SupplierQuotesScreen />;
}
