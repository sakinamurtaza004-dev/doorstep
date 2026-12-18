import { describe, expect, it } from "vitest";
import { parseWithRules } from "../src/parsers/rules";
import type { IncomingMessage } from "../src/types";

const TODAY = "2026-12-18";
const sms = (text: string, sender = "VM-INFO"): IncomingMessage => ({
  channel: "sms",
  sender,
  text,
  receivedAt: "2026-12-18T04:00:00Z",
});

describe("dropped messages", () => {
  it("drops bank debit texts", () => {
    const p = parseWithRules(sms("Rs.799.00 debited from A/c XX1234 on 18-Dec-26 to VPA bewakoof@icici. UPI Ref 634512345678. Not you? Call 1800..."), TODAY);
    expect(p.relevant).toBe(false);
  });

  it("drops login OTPs", () => {
    expect(parseWithRules(sms("482913 is your OTP to login to Myntra. Do not share it with anyone."), TODAY).relevant).toBe(false);
  });

  it("drops sale texts", () => {
    expect(parseWithRules(sms("Myntra End of Reason Sale is LIVE! Flat 50-80% off on 3L+ styles. Shop now https://myntr.it/a1b2"), TODAY).relevant).toBe(false);
  });
});

describe("courier texts", () => {
  it("reads a Delhivery out-for-delivery COD text", () => {
    const p = parseWithRules(
      sms("Your Delhivery shipment with AWB 1490811234567 from Bewakoof is out for delivery today. Please keep Rs.799 ready (COD). Share OTP 4821 with the delivery agent. Track: https://dlv.li/x7Yz", "JD-DLHVRY"),
      TODAY,
    );
    expect(p).toMatchObject({
      relevant: true,
      status: "out_for_delivery",
      courier: "Delhivery",
      awb: "1490811234567",
      brand: "Bewakoof",
      payment: "cod",
      codAmount: 79900,
      otp: "4821",
      eta: TODAY,
      trackingUrl: "https://dlv.li/x7Yz",
    });
    expect(p.warning).toBeUndefined();
  });

  it("reads a Blue Dart prepaid dispatch with a date", () => {
    const p = parseWithRules(
      sms("BLUEDART: Shipment 81234567890 for your order from Nike has been dispatched. Expected delivery by 21st Dec. This is a prepaid shipment. Track https://www.bluedart.com/tracking?awb=81234567890", "AX-BLUDRT"),
      TODAY,
    );
    expect(p).toMatchObject({
      status: "shipped",
      courier: "Blue Dart",
      awb: "81234567890",
      brand: "Nike",
      payment: "prepaid",
      eta: "2026-12-21",
    });
  });

  it("reads a Shiprocket D2C text", () => {
    const p = parseWithRules(
      sms("Hi, your order #1042 from The Souled Store has been shipped via Xpressbees. AWB: 14234567890123. Track: https://shiprocket.co/tracking/14234567890123"),
      TODAY,
    );
    expect(p).toMatchObject({
      status: "shipped",
      courier: "Xpressbees",
      awb: "14234567890123",
      orderRef: "1042",
      brand: "The Souled Store",
    });
  });

  it("reads a failed delivery", () => {
    const p = parseWithRules(sms("Ecom Express: Delivery attempt failed for AWB 7012345678 as customer was not available. Reschedule at https://ecomexpress.in/r/7012345678"), TODAY);
    expect(p).toMatchObject({ status: "failed", awb: "7012345678", courier: "Ecom Express" });
  });

  it("does not mistake a phone number for the AWB", () => {
    const p = parseWithRules(sms("Shadowfax: your parcel is out for delivery. Delivery partner Ravi 9876543210."), TODAY);
    expect(p.awb).toBeUndefined();
    expect(p.status).toBe("out_for_delivery");
  });
});

describe("shop messages", () => {
  it("reads a Flipkart COD order placed text", () => {
    const p = parseWithRules(
      sms("Order Placed: Your order for Puma Running Shoes worth Rs.2,499 has been placed. Order ID OD330012345678901234. Pay Rs.2,499 by cash on delivery."),
      TODAY,
    );
    expect(p).toMatchObject({
      status: "ordered",
      shop: "Flipkart",
      product: "Puma Running Shoes",
      orderRef: "OD330012345678901234",
      amount: 249900,
      payment: "cod",
      codAmount: 249900,
    });
  });

  it("reads an Amazon app notification", () => {
    const p = parseWithRules(
      { channel: "notification", sender: "in.amazon.mShop.android.shopping", title: "Out for delivery", text: "Your package with boAt Airdopes 141 will be delivered today. Order 408-1234567-1234567", receivedAt: "2026-12-18T04:00:00Z" },
      TODAY,
    );
    expect(p).toMatchObject({
      status: "out_for_delivery",
      shop: "Amazon",
      product: "boAt Airdopes 141",
      orderRef: "408-1234567-1234567",
      eta: TODAY,
    });
  });

  it("reads a brand order email", () => {
    const p = parseWithRules(
      {
        channel: "email",
        sender: "Nike India <orders@nike.in>",
        title: "Your order is confirmed",
        text: "Thanks for your order! Order #NK10293\nItem: Air Max 270\nTotal: ₹11,995\nPayment: Prepaid (UPI)",
        receivedAt: "2026-12-18T04:00:00Z",
      },
      TODAY,
    );
    expect(p).toMatchObject({
      status: "ordered",
      brand: "Nike India",
      product: "Air Max 270",
      orderRef: "NK10293",
      amount: 1199500,
      payment: "prepaid",
    });
  });
});

describe("product names", () => {
  it("does not take an order reference as the product", () => {
    const p = parseWithRules(sms("Your Myntra order 1234567-8901234 has been delivered. Rate your experience."), TODAY);
    expect(p.product).toBeUndefined();
    expect(p).toMatchObject({ status: "delivered", shop: "Myntra", orderRef: "1234567-8901234" });
  });
});

describe("scam texts", () => {
  it("flags a fake India Post address-update text", () => {
    const p = parseWithRules(sms("India Post: Your package is held at our warehouse due to an incomplete address. Update your address within 12 hours: https://indiapost-redelivery.top/in"), TODAY);
    expect(p.relevant).toBe(true);
    expect(p.warning).toMatch(/scam/);
  });

  it("does not flag a real courier link", () => {
    const p = parseWithRules(sms("Delhivery: we could not deliver AWB 1490811234567. Update your address or reschedule at https://www.delhivery.com/track/1490811234567"), TODAY);
    expect(p.warning).toBeUndefined();
    expect(p.status).toBe("failed");
  });
});

describe("brand and product from order texts forwarded on WhatsApp", () => {
  it("reads the brand from 'shopping with'", () => {
    const p = parseWithRules({ channel: "whatsapp", receivedAt: "2026-12-18T04:00:00Z", text: "Thanks for shopping with Bewakoof! Your order BWK558812 is confirmed. Amount payable on delivery: Rs. 799" }, "2026-12-18");
    expect(p).toMatchObject({ brand: "Bewakoof", orderRef: "BWK558812", payment: "cod", codAmount: 79900 });
  });

  it("reads the product from 'order <id> for <product>'", () => {
    const p = parseWithRules({ channel: "whatsapp", receivedAt: "2026-12-18T04:00:00Z", text: "Your Flipkart order OD330012345678901 for Puma Running Shoes has been placed. Cash on delivery: Rs. 2,499" }, "2026-12-18");
    expect(p).toMatchObject({ product: "Puma Running Shoes", shop: "Flipkart", payment: "cod" });
  });
});
