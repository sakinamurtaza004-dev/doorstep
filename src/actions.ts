import { newOrderFrom } from "./match";
import { Store } from "./store";
import type { Order, Parsed } from "./types";

/** "No, separate": takes the latest message off an order that was matched by a guess and gives it its own order. */
export async function splitLatest(db: D1Database, order: Order, now: string): Promise<Order | null> {
  const store = new Store(db);
  const last = await store.lastEvent(order.id);
  if (!last) return null;
  const parsed = JSON.parse(last.parsed) as Parsed;
  const fresh = await store.create(newOrderFrom(parsed, last.received_at));
  await db.prepare("UPDATE events SET order_id = ? WHERE id = ?").bind(fresh.id, last.id).run();

  const undo: Partial<Order> = { needs_review: 0 };
  if (parsed.awb && order.awb === parsed.awb) Object.assign(undo, { awb: null, courier: null, tracking_url: null, eta: null, status: "ordered" });
  if (parsed.otp && order.otp === parsed.otp) Object.assign(undo, { otp: null, otp_at: null });
  if (parsed.codAmount && order.cod_amount === parsed.codAmount) undo.cod_amount = null;
  await store.update(order.id, undo, now);
  return fresh;
}
