import Anthropic from "@anthropic-ai/sdk";
import type { IncomingMessage, Parsed, Payment, Status } from "../types";

const STATUSES: Status[] = ["ordered", "shipped", "in_transit", "out_for_delivery", "delivered", "failed", "returned", "cancelled"];

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type: [type, "null"], ...extra });

/** Every field is required but may be null, as structured outputs expect. */
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "relevant", "status", "brand", "product", "shop", "order_ref", "awb", "courier",
    "tracking_url", "amount_rupees", "payment", "cod_amount_rupees", "eta", "otp", "scam_warning",
  ],
  properties: {
    relevant: { type: "boolean", description: "True only if this is about a purchase, shipment or delivery addressed to the reader." },
    status: nullable("string", { enum: [...STATUSES, null] }),
    brand: nullable("string", { description: "The brand or seller the item is from, e.g. Nike, Bewakoof. Not the courier." }),
    product: nullable("string", { description: "Short product name as written, e.g. 'Air Max 270'. Add '+N more' if several items." }),
    shop: nullable("string", { description: "Where it was bought: Amazon, Flipkart, Myntra, Meesho, Instagram, or the brand's website." }),
    order_ref: nullable("string", { description: "The shop's order ID." }),
    awb: nullable("string", { description: "The courier tracking number (AWB / waybill)." }),
    courier: nullable("string", { description: "Delivery company, e.g. Delhivery, Blue Dart, Xpressbees, Ekart, India Post." }),
    tracking_url: nullable("string"),
    amount_rupees: nullable("number", { description: "Order total in rupees." }),
    payment: nullable("string", { enum: ["cod", "prepaid", null] }),
    cod_amount_rupees: nullable("number", { description: "Cash to pay at the door, in rupees, if cash on delivery." }),
    eta: nullable("string", { description: "Expected delivery date as YYYY-MM-DD." }),
    otp: nullable("string", { description: "Delivery OTP to give the delivery person. Never a login or bank OTP." }),
    scam_warning: nullable("string", { description: "One sentence if this looks like a fake courier/India Post message asking for a fee or address update via an unofficial link." }),
  },
} as const;

const SYSTEM = `You read one message from an Indian shopper's phone or inbox: an SMS, an app notification, an email, or a screenshot.
Pull out the order and delivery details it contains and return them in the given JSON format.

Rules:
- Use only what the message says. Use null for anything it doesn't state; never guess an order ID, AWB or amount.
- Couriers (Delhivery, Blue Dart, Xpressbees, Ecom Express, Shadowfax, DTDC, Ekart, India Post, Valmo) deliver parcels; they are never the brand.
- Shiprocket, ClickPost and similar are shipping software, not the courier or the brand.
- "COD", "cash on delivery", "pay ₹X to the delivery agent" mean payment = cod. "Prepaid", "paid online" mean prepaid.
- Bank alerts, login OTPs and pure marketing are relevant = false.
- Resolve "today" and "tomorrow" against the date the message arrived.`;

interface AiFields {
  relevant: boolean;
  status: Status | null;
  brand: string | null;
  product: string | null;
  shop: string | null;
  order_ref: string | null;
  awb: string | null;
  courier: string | null;
  tracking_url: string | null;
  amount_rupees: number | null;
  payment: Exclude<Payment, "unknown"> | null;
  cod_amount_rupees: number | null;
  eta: string | null;
  otp: string | null;
  scam_warning: string | null;
}

export interface AiImage {
  mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
  base64: string;
}

const rupees = (n: number | null) => (typeof n === "number" && n > 0 ? Math.round(n * 100) : undefined);
const opt = <T>(v: T | null): T | undefined => (v === null || v === "" ? undefined : v);

/**
 * Asks Claude to read a message the rules couldn't. Returns undefined if AI isn't set up,
 * the call fails, or the model declines; the caller then keeps the rules result.
 */
export async function parseWithAi(
  apiKey: string | undefined,
  model: string,
  msg: IncomingMessage,
  today: string,
  image?: AiImage,
): Promise<Parsed | undefined> {
  if (!apiKey) return undefined;
  const client = new Anthropic({ apiKey });

  const header = [
    `Arrived: ${today} (${msg.channel})`,
    msg.sender ? `From: ${msg.sender}` : "",
    msg.title ? `Subject/title: ${msg.title}` : "",
  ].filter(Boolean).join("\n");

  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (image) content.push({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } });
  content.push({ type: "text", text: `${header}\n\n${msg.text || "(see image)"}` });

  try {
    const res = await client.beta.messages.create({
      model,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: "user", content }],
    });
    if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") return undefined;
    const text = res.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") return undefined;
    const f = JSON.parse(text.text) as AiFields;
    if (!f.relevant) return { relevant: false, via: "ai" };
    return {
      relevant: true,
      via: "ai",
      status: opt(f.status) ?? undefined,
      brand: opt(f.brand),
      product: opt(f.product),
      shop: opt(f.shop),
      orderRef: opt(f.order_ref),
      awb: opt(f.awb)?.replace(/\s+/g, "").toUpperCase(),
      courier: opt(f.courier),
      trackingUrl: opt(f.tracking_url),
      amount: rupees(f.amount_rupees),
      payment: opt(f.payment),
      codAmount: rupees(f.cod_amount_rupees),
      eta: f.eta && /^\d{4}-\d{2}-\d{2}$/.test(f.eta) ? f.eta : undefined,
      otp: f.otp && /^\d{4,8}$/.test(f.otp) ? f.otp : undefined,
      warning: opt(f.scam_warning),
    };
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) console.error("AI read skipped: the Anthropic API key was rejected.");
    else if (err instanceof Anthropic.RateLimitError) console.error("AI read skipped: rate limited.");
    else if (err instanceof Anthropic.APIError) console.error(`AI read failed (${err.status}): ${err.message}`);
    else console.error("AI read failed:", err);
    return undefined;
  }
}

/**
 * Fills gaps in the rules result with what the AI found. For numbers (AWB, order ID, amounts, OTP)
 * the rules win, since they copy the text exactly; for names (product, brand) the AI wins.
 */
export function merge(rules: Parsed, ai: Parsed | undefined): Parsed {
  if (!ai) return rules;
  if (!ai.relevant) return rules.relevant && rules.status ? rules : { relevant: false, via: "ai" };
  const out: Parsed = { ...ai, via: "ai" };
  const aiWins = new Set<keyof Parsed>(["product", "brand", "via"]);
  for (const [k, v] of Object.entries(rules) as [keyof Parsed, unknown][]) {
    if (v === undefined) continue;
    if (aiWins.has(k) && out[k] !== undefined) continue;
    (out as unknown as Record<string, unknown>)[k] = v;
  }
  return out;
}
