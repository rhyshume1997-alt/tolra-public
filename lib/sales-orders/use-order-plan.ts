/**
 * BOUNDARY (module 3, Sales Orders): the machines planned on one order's lines (migration 043), as the words its detail shows.
 * Inputs: the opened order's id, and a number that goes up when its plan has been changed. Output: undefined while it is read, null when it
 * can't be read, "" when nothing is planned, else "Mill 6 h, Lathe 2.5 h", summed per machine as the job will hold it.
 * Must not change: a failed read is null, never "none planned"; an answer for an order that is no longer open is dropped; nothing is saved here.
 */
import { useEffect, useState } from "react";

import { describeMachines, type OrderPlanRow, sumMachineHours } from "@/lib/so-machines";
import { supabase } from "@/lib/supabase";

async function readOrderPlan(orderId: string): Promise<string | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from("sales_order_line_machines").select("machine_id, estimated_hours, line_key, sales_order_line_id, position, machines(name)").eq("sales_order_id", orderId);
  if (error) { console.error(error); return null; }
  const names = new Map<string, string>();
  const plan = (data ?? []).map((row): OrderPlanRow => {
    const machine = row.machines as unknown as { name?: string } | { name?: string }[] | null;
    names.set(String(row.machine_id), String((Array.isArray(machine) ? machine[0]?.name : machine?.name) ?? "Machine"));
    return { machine_id: String(row.machine_id), estimated_hours: Number(row.estimated_hours), line_key: Number(row.line_key), sales_order_line_id: row.sales_order_line_id ? String(row.sales_order_line_id) : null, position: Number(row.position) };
  });
  return describeMachines(sumMachineHours(plan).map((m) => ({ name: names.get(m.machine_id) ?? "Machine", hours: m.hours })));
}

export function useOrderPlan(orderId: string | undefined, changed: number): string | null | undefined {
  const [answer, setAnswer] = useState<{ of: string; plan: string | null } | null>(null);
  useEffect(() => {
    if (!orderId) return;
    let open = true;
    void readOrderPlan(orderId).catch(() => null).then((plan) => { if (open) setAnswer({ of: orderId, plan }); });
    return () => { open = false; };
  }, [changed, orderId]);
  return orderId && answer?.of === orderId ? answer.plan : undefined;
}
