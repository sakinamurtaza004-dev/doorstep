import type { Order, Status } from "./types";

export function rupees(paise: number | null | undefined): string {
  if (!paise) return "₹0";
  const r = paise / 100;
  return "₹" + r.toLocaleString("en-IN", { maximumFractionDigits: r % 1 ? 2 : 0 });
}

export const STATUS_LABEL: Record<Status, string> = {
  ordered: "Ordered",
  shipped: "Shipped",
  in_transit: "On the way",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  failed: "Delivery failed",
  returned: "Returned",
  cancelled: "Cancelled",
};

/** The most human name we have for an order: the product, else the brand, else the courier and tracking number. */
export function titleOf(o: Order): string {
  if (o.product) return o.product;
  if (o.brand) return `${o.brand} order`;
  if (o.shop) return `${o.shop} order`;
  if (o.courier) return `${o.courier} parcel${o.awb ? " " + o.awb.slice(-4) : ""}`;
  return "Unknown parcel";
}

/** "Nike · via Blue Dart" style source line. */
export function sourceOf(o: Order): string {
  const from = o.brand && o.shop && o.brand !== o.shop ? `${o.brand} on ${o.shop}` : o.brand ?? o.shop;
  return [from, o.courier ? `via ${o.courier}` : null].filter(Boolean).join(" · ");
}

/** Money still to pay at the door, or null for prepaid / already paid. */
export function dueOf(o: Order): number | null {
  if (o.payment !== "cod" || o.paid) return null;
  return o.cod_amount ?? o.amount ?? null;
}

export function paymentLabel(o: Order): string {
  if (o.payment === "prepaid") return "Prepaid";
  if (o.payment === "cod") return o.paid ? "COD · paid" : `COD ${dueOf(o) ? rupees(dueOf(o)) : "(amount unknown)"}`;
  return "Payment unknown";
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** One order as a Telegram line (Telegram HTML). */
export function telegramLine(o: Order): string {
  const parts = [`<b>#${o.id} ${escapeHtml(titleOf(o))}</b>`];
  const src = sourceOf(o);
  if (src) parts.push(escapeHtml(src));
  parts.push(`${STATUS_LABEL[o.status]} · ${paymentLabel(o)}`);
  if (o.otp && (o.status === "out_for_delivery" || o.status === "failed")) parts.push(`OTP <code>${escapeHtml(o.otp)}</code>`);
  if (o.needs_review) parts.push("<i>Matched by a guess. Check with /fix " + o.id + "</i>");
  return parts.join("\n");
}
