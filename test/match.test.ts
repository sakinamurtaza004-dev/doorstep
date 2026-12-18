import { describe, expect, it } from "vitest";
import { canMove, decide, newOrderFrom, patchFor } from "../src/match";
import { parseWithRules } from "../src/parsers/rules";
import type { IncomingMessage, Order } from "../src/types";

const TODAY = "2026-12-18";

/** A tiny in-memory version of the pipeline: read a message, decide, apply. */
function makeInbox() {
  const orders: Order[] = [];
  let nextId = 1;
  const read = (msg: Partial<IncomingMessage> & { text: string }) => {
    const m: IncomingMessage = { channel: "sms", receivedAt: "2026-12-18T04:00:00Z", ...msg };
    const p = parseWithRules(m, TODAY);
    if (!p.relevant) return { decision: undefined, order: undefined };
    const d = decide(p, orders, m.receivedAt);
    let order: Order;
    if (d.action === "update") {
      order = orders.find((o) => o.id === d.orderId)!;
      Object.assign(order, patchFor(order, p, m.receivedAt));
      if (d.guess) order.needs_review = 1;
    } else {
      const base = d.copyFrom ? orders.find((o) => o.id === d.copyFrom) : undefined;
      order = { id: nextId++, ...newOrderFrom(p, m.receivedAt, base) };
      if (d.guess) order.needs_review = 1;
      orders.push(order);
    }
    return { decision: d, order };
  };
  return { orders, read };
}

describe("joining shop and courier messages", () => {
  it("joins a brand email and a courier text by brand", () => {
    const inbox = makeInbox();
    inbox.read({ channel: "email", sender: "Nike <orders@nike.in>", title: "Order confirmed", text: "Thanks for your order! Order #NK10293\nItem: Air Max 270\nTotal: ₹11,995\nPayment: Prepaid" });
    const { decision } = inbox.read({ text: "BLUEDART: Shipment 81234567890 for your order from Nike has been dispatched. Expected delivery by 21st Dec." });
    expect(decision).toMatchObject({ action: "update", guess: false });
    expect(inbox.orders).toHaveLength(1);
    expect(inbox.orders[0]).toMatchObject({ product: "Air Max 270", awb: "81234567890", courier: "Blue Dart", status: "shipped", payment: "prepaid", eta: "2026-12-21" });
  });

  it("follows a tracking number through to delivery and takes the OTP", () => {
    const inbox = makeInbox();
    inbox.read({ text: "Hi, your order #1042 from The Souled Store has been shipped via Xpressbees. AWB: 14234567890123." });
    inbox.read({ text: "Xpressbees: AWB 14234567890123 is out for delivery. Pay Rs.1,299 in cash. OTP 5512." });
    inbox.read({ text: "Xpressbees: AWB 14234567890123 has been delivered. Thank you." });
    expect(inbox.orders).toHaveLength(1);
    expect(inbox.orders[0]).toMatchObject({ status: "delivered", payment: "cod", cod_amount: 129900, otp: "5512", brand: "The Souled Store" });
  });

  it("guesses when a bare courier text could only be one order, and marks it for review", () => {
    const inbox = makeInbox();
    inbox.read({ text: "Order Placed: Your order for Puma Running Shoes worth Rs.2,499 has been placed. Order ID OD330012345678901234. Cash on delivery." });
    const { decision } = inbox.read({ text: "Ekart: Your shipment 4567890123456 is out for delivery. Collect Rs.2499. OTP 8890" });
    expect(decision).toMatchObject({ action: "update", guess: true });
    expect(inbox.orders).toHaveLength(1);
    expect(inbox.orders[0]).toMatchObject({ product: "Puma Running Shoes", awb: "4567890123456", needs_review: 1, otp: "8890" });
  });

  it("keeps two orders apart when the COD amount doesn't fit", () => {
    const inbox = makeInbox();
    inbox.read({ text: "Order Placed: Your order for Puma Running Shoes worth Rs.2,499 has been placed. Order ID OD330012345678901234. Cash on delivery." });
    inbox.read({ text: "Delhivery: AWB 1490811234567 is out for delivery. Keep Rs.349 ready (COD)." });
    expect(inbox.orders).toHaveLength(2);
  });

  it("gives a stand-alone OTP to the parcel out for delivery", () => {
    const inbox = makeInbox();
    inbox.read({ text: "Your Delhivery shipment with AWB 1490811234567 from Bewakoof is out for delivery today." });
    const { decision } = inbox.read({ text: "Delhivery: Share OTP 7731 with our delivery partner to receive your parcel." });
    expect(decision).toMatchObject({ action: "update" });
    expect(inbox.orders[0].otp).toBe("7731");
  });

  it("treats a second tracking number on one order as a split shipment", () => {
    const inbox = makeInbox();
    inbox.read({ channel: "notification", sender: "in.amazon", title: "Shipped", text: "Your package with Kindle Paperwhite has been shipped. Order 408-1234567-1234567. Tracking ID 3829100011" });
    inbox.read({ channel: "notification", sender: "in.amazon", title: "Shipped", text: "Your package with Kindle Cover has been shipped. Order 408-1234567-1234567. Tracking ID 3829100099" });
    expect(inbox.orders).toHaveLength(2);
    expect(inbox.orders[1].order_ref).toBe("408-1234567-1234567");
  });
});

describe("cases found in the end-to-end run", () => {
  it("treats 'Nike India' and 'Nike' as the same seller", () => {
    const inbox = makeInbox();
    inbox.read({ channel: "email", sender: "Nike India <orders@nike.in>", title: "Order confirmed", text: "Thanks for your order! Order #NK10293\nItem: Air Max 270\nTotal: ₹11,995" });
    const { decision } = inbox.read({ text: "BLUEDART: Shipment 81234567890 for your order from Nike has been dispatched." });
    expect(decision).toMatchObject({ action: "update", guess: false });
  });

  it("never attaches another brand's parcel to an Amazon order", () => {
    const inbox = makeInbox();
    inbox.read({ channel: "notification", sender: "in.amazon", title: "Shipped", text: "Your package with boAt Airdopes 141 has been shipped. Order 408-1234567-1234567. Arriving tomorrow." });
    inbox.read({ text: "Hi, your order #1042 from The Souled Store has been shipped via Xpressbees. AWB: 14234567890123." });
    expect(inbox.orders).toHaveLength(2);
    expect(inbox.orders[0].awb).toBeNull();
  });
});

describe("status moves", () => {
  it("never moves backwards, except to a failed attempt", () => {
    expect(canMove("delivered", "shipped")).toBe(false);
    expect(canMove("out_for_delivery", "failed")).toBe(true);
    expect(canMove("failed", "out_for_delivery")).toBe(true);
    expect(canMove("delivered", "failed")).toBe(false);
  });
});

describe("courier texts that name the shop but carry no tracking number", () => {
  it("joins 'Your Flipkart parcel… pay Rs 2,499' to the Flipkart COD order, as a guess", () => {
    const inbox = makeInbox();
    inbox.read({ channel: "whatsapp", text: "Your Flipkart order OD330012345678901 for Puma Running Shoes has been placed. Cash on delivery: Rs. 2,499" });
    inbox.read({ channel: "whatsapp", text: "Thanks for shopping with Bewakoof! Your order BWK558812 is confirmed. Amount payable on delivery: Rs. 799" });
    const { decision } = inbox.read({ sender: "AD-EKARTL", text: "Ekart: Your Flipkart parcel is out for delivery today. Please pay Rs. 2,499 at the time of delivery. OTP 7712" });
    expect(decision).toMatchObject({ action: "update", orderId: 1, guess: true });
    expect(inbox.orders).toHaveLength(2);
    expect(inbox.orders[0]).toMatchObject({ status: "out_for_delivery", otp: "7712", courier: "Ekart", needs_review: 1 });
  });

  it("doesn't join when the amount to pay is different", () => {
    const inbox = makeInbox();
    inbox.read({ channel: "whatsapp", text: "Your Flipkart order OD330012345678901 for Puma Running Shoes has been placed. Cash on delivery: Rs. 2,499" });
    const { decision } = inbox.read({ sender: "AD-EKARTL", text: "Ekart: Your Flipkart parcel is out for delivery today. Please pay Rs. 649 at the time of delivery." });
    expect(decision).toMatchObject({ action: "create" });
  });
});
