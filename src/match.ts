import { STATUS_RANK, type Order, type Parsed, type Status } from "./types";

export type Decision =
  | { action: "update"; orderId: number; reason: string; guess: boolean }
  | { action: "create"; reason: string; guess: boolean; copyFrom?: number };

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const same = (a: string | null | undefined, b: string | null | undefined) => norm(a) !== "" && norm(a) === norm(b);
const daysBetween = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86_400_000;
const FINAL: Status[] = ["delivered", "returned", "cancelled"];

/** Both sides are known and name the same thing ("Nike" and "Nike India" count as the same). */
const matches = (a: string | null | undefined, b: string | null | undefined) =>
  norm(a) !== "" && norm(b) !== "" && (norm(a) === norm(b) || norm(a).includes(norm(b)) || norm(b).includes(norm(a)));

/** Couriers and brands "agree" when either side is unknown or both say the same thing. */
const agrees = (a: string | null | undefined, b: string | null | undefined) => !norm(a) || !norm(b) || norm(a) === norm(b) ||
  norm(a).includes(norm(b)) || norm(b).includes(norm(a));

/**
 * Decides which order a message belongs to.
 * `candidates` are recent orders (open ones, plus ones delivered in the last week).
 */
export function decide(p: Parsed, candidates: Order[], now: string): Decision {
  // 1. Same tracking number.
  if (p.awb) {
    const hit = candidates.find((o) => same(o.awb, p.awb));
    if (hit) return { action: "update", orderId: hit.id, reason: "same tracking number", guess: false };
  }

  // 2. Same order number. A second tracking number on the same order means a split shipment.
  if (p.orderRef) {
    const hits = candidates.filter((o) => same(o.order_ref, p.orderRef));
    if (hits.length) {
      const free = hits.find((o) => !o.awb || !p.awb);
      if (free) return { action: "update", orderId: free.id, reason: "same order number", guess: false };
      return { action: "create", reason: "second shipment of the same order", guess: false, copyFrom: hits[0].id };
    }
  }

  // 3. Same tracking link.
  if (p.trackingUrl) {
    const hit = candidates.find((o) => o.tracking_url && o.tracking_url === p.trackingUrl);
    if (hit) return { action: "update", orderId: hit.id, reason: "same tracking link", guess: false };
  }

  const open = candidates.filter((o) => !FINAL.includes(o.status) && daysBetween(o.created_at, now) <= 30);

  // 4. A courier text with a new tracking number: look for an order that has no tracking number yet.
  if (p.awb) {
    const fits = open.filter((o) => !o.awb && agrees(o.courier, p.courier) && sellerAgrees(o, p) && moneyAgrees(o, p) &&
      (!o.order_ref || !p.orderRef || same(o.order_ref, p.orderRef)));
    const strong = fits.filter((o) => matches(o.brand, p.brand) || matches(o.product, p.product));
    if (strong.length === 1) return { action: "update", orderId: strong[0].id, reason: "same brand, new tracking number", guess: false };
    if (fits.length === 1) return { action: "update", orderId: fits[0].id, reason: "only order waiting for a courier", guess: true };
    if (fits.length > 1) return { action: "create", reason: `could be one of ${fits.length} orders`, guess: true };
    return { action: "create", reason: "new tracking number", guess: false };
  }

  // 5. No numbers at all: match on product, then brand.
  // The seller can be a brand ("Bewakoof") or the shop it was bought on ("Your Flipkart parcel").
  const seller = p.brand ?? p.shop;
  if (p.product || seller) {
    const byProduct = p.product ? open.filter((o) => same(o.product, p.product)) : [];
    if (byProduct.length === 1) return { action: "update", orderId: byProduct[0].id, reason: "same product", guess: false };
    const byBrand = seller
      ? open.filter((o) => (matches(o.brand, seller) || matches(o.shop, seller)) && moneyAgrees(o, p) && agrees(o.courier, p.courier))
      : [];
    if (byBrand.length === 1 && !p.orderRef) return { action: "update", orderId: byBrand[0].id, reason: p.brand ? "same brand" : "same shop", guess: !p.product };
  }

  // 6. A delivery OTP on its own: give it to the parcel that's out for delivery.
  if (p.otp && !p.orderRef) {
    const ofd = open.filter((o) => (o.status === "out_for_delivery" || o.status === "in_transit" || o.status === "shipped") && agrees(o.courier, p.courier));
    const today = ofd.filter((o) => o.status === "out_for_delivery");
    const pick = today.length === 1 ? today[0] : ofd.length === 1 ? ofd[0] : undefined;
    if (pick) return { action: "update", orderId: pick.id, reason: "delivery OTP for the parcel on its way", guess: today.length !== 1 };
  }

  // 7. A courier status with nothing to identify it (e.g. "your Shadowfax parcel is out for delivery").
  if (p.courier && p.status && !p.orderRef && !p.brand && !p.product) {
    const fits = open.filter((o) => same(o.courier, p.courier));
    if (fits.length === 1) return { action: "update", orderId: fits[0].id, reason: `only open ${p.courier} parcel`, guess: true };
  }

  return { action: "create", reason: "new order", guess: false };
}

/** The seller on the order and in the message don't contradict each other (Amazon vs The Souled Store would). */
function sellerAgrees(o: Order, p: Parsed): boolean {
  const ours = [o.brand, o.shop].filter(Boolean);
  const theirs = [p.brand, p.shop].filter(Boolean);
  if (!ours.length || !theirs.length) return true;
  return ours.some((a) => theirs.some((b) => matches(a, b)));
}

function moneyAgrees(o: Order, p: Parsed): boolean {
  if (!p.codAmount) return true;
  const known = o.cod_amount ?? o.amount;
  return !known || Math.abs(known - p.codAmount) <= 100;
}

export function canMove(from: Status, to: Status): boolean {
  if (from === to) return false;
  // A failed attempt usually follows "out for delivery", so allow that step back.
  if (to === "failed") return ["shipped", "in_transit", "out_for_delivery"].includes(from);
  return STATUS_RANK[to] > STATUS_RANK[from];
}

/** The fields to change on an order after reading a new message about it. */
export function patchFor(o: Order, p: Parsed, receivedAt: string): Partial<Order> {
  const patch: Partial<Order> = {};
  const fill = <K extends keyof Order>(key: K, value: Order[K] | undefined) => {
    if (value !== undefined && value !== null && (o[key] === null || o[key] === undefined)) patch[key] = value;
  };
  fill("brand", p.brand);
  fill("product", p.product);
  fill("shop", p.shop);
  fill("order_ref", p.orderRef);
  fill("awb", p.awb);
  fill("courier", p.courier);
  fill("tracking_url", p.trackingUrl);
  fill("amount", p.amount);

  if (p.status && canMove(o.status, p.status)) patch.status = p.status;
  // The newest message wins for things that change: payment mode, amount due, date, OTP.
  if (p.payment && p.payment !== o.payment) patch.payment = p.payment;
  if (p.payment === "prepaid") patch.cod_amount = null;
  if (p.codAmount && p.codAmount !== o.cod_amount) patch.cod_amount = p.codAmount;
  if (p.eta && p.eta !== o.eta) patch.eta = p.eta;
  if (p.otp && p.otp !== o.otp) {
    patch.otp = p.otp;
    patch.otp_at = receivedAt;
  }
  return patch;
}

/** A new order built from a message (and, for a split shipment, from the order it split from). */
export function newOrderFrom(p: Parsed, receivedAt: string, base?: Order): Omit<Order, "id"> {
  return {
    brand: p.brand ?? base?.brand ?? null,
    product: p.product ?? base?.product ?? null,
    shop: p.shop ?? base?.shop ?? null,
    order_ref: p.orderRef ?? base?.order_ref ?? null,
    awb: p.awb ?? null,
    courier: p.courier ?? null,
    tracking_url: p.trackingUrl ?? null,
    amount: p.amount ?? null,
    payment: p.payment ?? base?.payment ?? "unknown",
    cod_amount: p.codAmount ?? null,
    paid: 0,
    status: p.status ?? (p.otp ? "out_for_delivery" : "ordered"),
    eta: p.eta ?? null,
    otp: p.otp ?? null,
    otp_at: p.otp ? receivedAt : null,
    owner: base?.owner ?? null,
    hidden: base?.hidden ?? 0,
    needs_review: 0,
    created_at: receivedAt,
    updated_at: receivedAt,
  };
}
