/**
 * BOUNDARY (module 3, Sales Orders): Convert acts on an order as it is in the database now, not as this tab last read it. (Despatch checks the
 * same inside its own save: lib/sales-orders/despatch-status.ts.)
 * Inputs: the signed-in person's own client and the order pressed. Output: nothing, or a refusal (OrderClosedError) for the page to show.
 * Must not change: a cancelled or closed order is never made into a job, and a read that failed stops it (the database itself would make one).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isClosedOrder } from "@/lib/sales-order-convert";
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
