"use client";

/** Admin Data presentation: the new view is the only view; it uses the existing admin gate and data controls. */

import { AdminDataRedesign } from "@/components/admin/admin-data-redesign";
import { DataImport } from "@/components/data-import";
import { RoleGate } from "@/components/role-gate";
import { SliqImport } from "@/components/sliq-import";

/** Admin > Data (migration 076): import customers, suppliers, stock, quotes, sales orders, jobs, purchase orders, invoices and payments from one upload. */
export default function AdminDataPage() {
  const body = (
    <>
        <DataImport />
        <SliqImport />
    </>
  );

  return (
    <RoleGate allowed={["admin"]}>
      <AdminDataRedesign>{body}</AdminDataRedesign>
    </RoleGate>
  );
}
