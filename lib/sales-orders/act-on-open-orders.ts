/**
 * BOUNDARY (module 3, Sales Orders): Convert and Despatch act on an order as it is in the database now, not as this tab last read it.
 * Inputs: the signed-in person's own client and the orders pressed. Outputs: a refusal (OrderClosedError), or which orders were despatched
 * and which were left alone because they had changed. The page only calls these and shows the answer.
 * Must not change:
 * - a cancelled or closed order is never made into a job, and a read that failed stops it (the database itself would make one);
 * - Despatch only changes an order that is still open and has no job, in the same rules as canDespatch.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { DESPATCHABLE_STATUSES, isClosedOrder } from "@/lib/sales-order-convert";
import type { SalesOrder } from "@/lib/sales-orders/sales-order-row";
import { ValidationError } from "@/lib/validation/schemas";

export type OrdersClient = Pick<SupabaseClient, "from">;

export const ORDER_IS_CLOSED = "This order was cancelled or closed since you opened the list, so no job was made.";
export const ORDER_IS_GONE = "This order isn't there any more, so no job was made.";

/** The list on screen is out of date: the page reads it again. */
export class OrderClosedError extends ValidationError {}

/** Read just before Convert to Job. Throws when the order has been cancelled or closed since, is gone, or can't be read. */
export async function assertOrderNotClosed(client: OrdersClient, orderId: string): Promise<void> {
  const { data, error } = await client.from("sales_orders").select("status").eq("id", orderId).maybeSingle();
  if (error) throw error;
  if (!data) throw new OrderClosedError(ORDER_IS_GONE);
  if (isClosedOrder(data as { status?: string | null })) throw new OrderClosedError(ORDER_IS_CLOSED);
}

/** Marks the orders despatched where they still may be. `left`: changed by someone else since, so not touched. Sample rows (`demo`) have no id. */
export async function despatchOpenOrders(client: OrdersClient | null, orders: SalesOrder[], demo: boolean): Promise<{ moved: SalesOrder[]; left: SalesOrder[] }> {
  const ids = orders.flatMap((order) => (order.id ? [order.id] : []));
  if ((ids.length && !client) || (ids.length < orders.length && !demo)) throw new Error("Supabase is not configured.");
  if (!ids.length) return { moved: orders, left: [] };
  const { data, error } = await client!.from("sales_orders").update({ status: "despatched" }).in("id", ids)
    .filter("status", "in", `(${DESPATCHABLE_STATUSES.join(",")})`).is("converted_to_job_id", null).select("id");
  if (error) throw error;
  const saved = new Set((data ?? []).map((row) => String(row.id)));
  const done = (order: SalesOrder) => !order.id || saved.has(order.id);
  return { moved: orders.filter(done), left: orders.filter((order) => !done(order)) };
}

export const notDespatched = (left: SalesOrder[]): string =>
  `${left.map((order) => order.ref).join(", ")} not despatched: cancelled, closed or changed since you opened the list.`;
