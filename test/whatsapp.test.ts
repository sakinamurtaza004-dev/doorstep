import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { chatLine, oneLine } from "../src/format";
import { joinQueued, messagesOf, parseCommand, validSignature } from "../src/whatsapp";
import type { Order } from "../src/types";

describe("typed commands", () => {
  it("reads short commands, with or without a slash or #", () => {
    expect(parseCommand("today")).toEqual({ cmd: "today", args: [] });
    expect(parseCommand("/List")).toEqual({ cmd: "list", args: [] });
    expect(parseCommand("paid 12")).toEqual({ cmd: "paid", args: ["12"] });
    expect(parseCommand("Paid #12")).toEqual({ cmd: "paid", args: ["12"] });
    expect(parseCommand("for 3 Mom and Dad")).toEqual({ cmd: "for", args: ["3", "Mom", "and", "Dad"] });
    expect(parseCommand("merge 12 15")).toEqual({ cmd: "merge", args: ["12", "15"] });
    expect(parseCommand("fix")).toEqual({ cmd: "fix", args: [] });
  });

  it("treats forwarded texts as messages, not commands", () => {
    expect(parseCommand("Paid successfully")).toBeNull();
    expect(parseCommand("Today your order will be delivered")).toBeNull();
    expect(parseCommand("Your Delhivery shipment 1490811234567 is out for delivery today. Pay Rs 799.")).toBeNull();
    expect(parseCommand("got 12 thanks")).toBeNull();
    expect(parseCommand("merge 12")).toBeNull();
    expect(parseCommand("list\nof things")).toBeNull();
  });
});

describe("Meta webhook", () => {
  const body = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550001111", phone_number_id: "PNID" },
              contacts: [{ profile: { name: "Me" }, wa_id: "919800000001" }],
              messages: [{ from: "919800000001", id: "wamid.1", timestamp: "1766030400", type: "text", text: { body: "today" } }],
            },
          },
          { field: "messages", value: { metadata: { phone_number_id: "PNID" }, statuses: [{ id: "wamid.0", status: "read" }] } },
        ],
      },
    ],
  };

  it("pulls out messages for this number and skips status receipts", () => {
    expect(messagesOf(body, "PNID")).toHaveLength(1);
    expect(messagesOf(body, "OTHER")).toHaveLength(0);
    expect(messagesOf({}, "PNID")).toHaveLength(0);
  });

  it("accepts only bodies signed with the app secret", async () => {
    const raw = new TextEncoder().encode(JSON.stringify(body));
    const good = "sha256=" + createHmac("sha256", "s3cret").update(raw).digest("hex");
    expect(await validSignature(raw, good, "s3cret")).toBe(true);
    expect(await validSignature(raw, good, "other")).toBe(false);
    expect(await validSignature(raw, null, "s3cret")).toBe(false);
    expect(await validSignature(raw, good, undefined)).toBe(false);
    const tampered = new TextEncoder().encode(JSON.stringify(body).replace("today", "drop 1"));
    expect(await validSignature(tampered, good, "s3cret")).toBe(false);
  });
});

describe("WhatsApp text", () => {
  const order: Order = {
    id: 7, brand: "Bewakoof", product: "Oversized *Tee*", shop: null, order_ref: null, awb: "1490811234567", courier: "Delhivery",
    tracking_url: null, amount: 79900, payment: "cod", cod_amount: 79900, paid: 0, status: "out_for_delivery", eta: null,
    otp: "4821", otp_at: null, owner: "Mom", hidden: 0, needs_review: 0, created_at: "", updated_at: "",
  };

  it("formats an order and keeps shop text from adding formatting", () => {
    expect(chatLine(order)).toBe("*#7 Oversized Tee*\nBewakoof · via Delhivery\nOut for delivery · COD ₹799\nOTP `4821`\nFor Mom");
  });

  it("squashes a message onto one line for the template", () => {
    expect(oneLine("🚚 *Out for delivery*\n\n*#7 Tee*\nCOD ₹799")).toBe("🚚 Out for delivery · #7 Tee · COD ₹799");
    expect(oneLine("x".repeat(700)).length).toBe(600);
  });

  it("joins waiting updates and keeps under WhatsApp's 4096 limit", () => {
    expect(joinQueued(["one"])).toBe("one");
    expect(joinQueued(["one", "two"])).toContain("2 updates while you were away");
    expect(joinQueued(Array(10).fill("y".repeat(600))).length).toBeLessThanOrEqual(4096);
  });
});
