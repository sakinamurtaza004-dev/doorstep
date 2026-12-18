import type { IncomingMessage, Parsed, Payment, Status } from "../types";
import { parseEta } from "../time";

/** Couriers seen in Indian delivery SMS. `re` matches the name in the text or the sender ID. */
export const COURIERS: { name: string; re: RegExp }[] = [
  { name: "Delhivery", re: /delhivery|dlhvry|delhvy/i },
  { name: "Blue Dart", re: /blue ?dart|bludrt|bluedt/i },
  { name: "Xpressbees", re: /xpress ?bees|xpresb|xbees/i },
  { name: "Ecom Express", re: /ecom ?express|ecomxp/i },
  { name: "Shadowfax", re: /shadow ?fax|shdwfx/i },
  { name: "DTDC", re: /\bdtdc/i },
  { name: "Ekart", re: /\bekart/i },
  { name: "India Post", re: /india ?post|speed ?post|indpst|indpost/i },
  { name: "Amazon Shipping", re: /amazon (shipping|transportation|logistics)|amzl\b/i },
  { name: "Valmo", re: /\bvalmo/i },
  { name: "Smartr", re: /\bsmartr\b/i },
  { name: "Professional Couriers", re: /professional couriers?/i },
  { name: "Gati", re: /\bgati\b/i },
  { name: "Shree Maruti", re: /shree maruti|shrmrt/i },
];

/** Shops and marketplaces. A brand that isn't one of these is treated as a direct (website/Insta) brand. */
export const SHOPS: { name: string; re: RegExp }[] = [
  { name: "Amazon", re: /amazon|amzn/i },
  { name: "Flipkart", re: /flipkart|fkrt/i },
  { name: "Myntra", re: /myntra|myntr/i },
  { name: "Meesho", re: /meesho/i },
  { name: "Ajio", re: /\bajio/i },
  { name: "Nykaa", re: /nykaa/i },
  { name: "Tata CLiQ", re: /tata ?cliq/i },
  { name: "Snapdeal", re: /snapdeal/i },
  { name: "FirstCry", re: /firstcry/i },
  { name: "JioMart", re: /jiomart/i },
  { name: "Croma", re: /\bcroma\b/i },
  { name: "Lenskart", re: /lenskart/i },
  { name: "Purplle", re: /purplle/i },
];

const SHOPPING_WORDS =
  /\b(orders?|shipment|shipped|dispatch\w*|courier|parcel|package|consignment|awb|waybill|tracking|track|deliver\w*|out for delivery|cod|cash on delivery)\b/i;

const MONEY_WORDS =
  /(a\/c|acct|account)\s*(no\.?\s*)?[x*]+|\bdebited\b|\bcredited\b|upi ref|card ending|\bneft\b|\bimps\b|avl\.? bal|available balance|\bemi\b|credit card|net ?banking|\bloan\b/i;

const LOGIN_OTP = /\b(login|log in|sign ?in|verify|verification|password|txn|transaction|registration)\b/i;

const MARKETING = /(\d+% off|\bsale\b|coupon|cashback|offer ends|shop now|use code|limited time|deal of the day)/i;

const URL_RE = /https?:\/\/[^\s"'<>)\]]+/gi;
const TRACKING_HOSTS =
  /track|shiprocket|delhivery|bluedart|xpressbees|ecomexpress|shadowfax|dtdc|ekart|indiapost|amzn|fkrt|myntr|meesho|ajio|nykaa|shipway|clickpost|pickrr|nimbuspost|valmo|bit\.ly|tinyurl|shrsl|gokwik|shopflo/i;

const GENERIC_PRODUCT =
  /^(your |the |an? )?(order|orders|package|parcel|shipment|item|items|product|consignment|courier|delivery|it|this)\b/i;

const NOT_A_BRAND = /^(the|your|our|us|a|an|seller|store|warehouse|hub|facility|origin|today|tomorrow|india|order|team|customer)$/i;

/** True when a message is about something you ordered, and not a bank, login or marketing text. */
export function isRelevant(msg: IncomingMessage): boolean {
  const text = `${msg.title ?? ""}\n${msg.text}`;
  const named = COURIERS.some((c) => c.re.test(text) || c.re.test(msg.sender ?? "")) ||
    SHOPS.some((s) => s.re.test(text) || s.re.test(msg.sender ?? ""));
  const shoppingWords = SHOPPING_WORDS.test(text);

  // Bank and card messages never go any further, even if they mention a shop.
  if (MONEY_WORDS.test(text) && !/(awb|waybill|shipment|courier|out for delivery|shipped)/i.test(text)) return false;
  // Login / payment OTPs are dropped; delivery OTPs are kept.
  if (/\botp\b|one.time.password|verification code/i.test(text) && LOGIN_OTP.test(text) && !/deliver|courier|parcel|shipment|awb/i.test(text)) {
    return false;
  }
  if (!shoppingWords && !named) return false;
  // Sale and coupon texts from shops are ignored unless they carry an order or tracking number.
  if (MARKETING.test(text) && !findAwb(text) && !findOrderRef(text) && !detectStatus(text)) return false;
  return shoppingWords;
}

export function detectStatus(text: string): Status | undefined {
  const t = text.toLowerCase();
  if (/\brto\b|returned to (the )?(seller|origin|sender)|return(ed)? to origin|being returned to/.test(t)) return "returned";
  if (/(has been|is|was|been|order|shipment|successfully) cancell?ed/.test(t)) return "cancelled";
  if (/(has been|was|successfully|is|been) delivered|\bdelivered (to|successfully|at|on)\b|^\s*delivered\b|order delivered/.test(t) &&
    !/(will be|to be|shall be|should be) delivered/.test(t)) {
    return "delivered";
  }
  if (/delivery attempt|attempted delivery|could ?n[o']t be delivered|unable to deliver|undelivered|delivery (has )?failed|failed delivery|not (be )?delivered|we missed you|customer (was )?not available|reschedul/.test(t)) {
    return "failed";
  }
  if (/out for delivery|\bofd\b|arriving today|will be delivered today|delivery (executive|agent|associate|boy) .{0,30}(is|will) (on the way|arriv|reach)/.test(t)) {
    return "out_for_delivery";
  }
  if (/in transit|reached .{0,40}(hub|facility|centre|center|city)|arrived at|on (its|the) way|in your city|at the nearest hub/.test(t)) return "in_transit";
  if (/\bshipped\b|dispatched|picked up|handed over to|been packed|manifested|ready to ship/.test(t)) return "shipped";
  if (/order (has been |is )?(placed|confirmed|received)|thank(s| you) for (your )?(order|shopping|purchas)|we('ve| have) (received|got) your order|order confirmation/.test(t)) {
    return "ordered";
  }
  return undefined;
}

export function toPaise(raw: string): number {
  return Math.round(Number(raw.replace(/,/g, "")) * 100);
}

const MONEY = String.raw`(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)`;

export function findPayment(text: string): { payment?: Payment; codAmount?: number } {
  const t = text.toLowerCase();
  if (/prepaid|already paid|paid online|payment (has been )?received|no (amount|cash|payment) (is )?(to be )?(collected|paid|due|required|payable)|nothing to pay|amount (due|payable)\s*:?\s*(rs\.?|inr|₹)?\s*0\b/.test(t)) {
    return { payment: "prepaid" };
  }
  const before = t.match(
    new RegExp(String.raw`(?:\bcod\b|cash on delivery|collect(?:able)?|amount (?:to be )?(?:collected|payable|due)|(?:to )?pay\b|keep|payable)[^₹\d]{0,30}` + MONEY, "i"),
  );
  if (before) return { payment: "cod", codAmount: toPaise(before[1]) };
  const after = t.match(new RegExp(MONEY + String.raw`\s*(?:\(cod\)|cod\b|cash|to be (?:collected|paid)|in cash|payable)`, "i"));
  if (after) return { payment: "cod", codAmount: toPaise(after[1]) };
  if (/cash on delivery|\bcod\b|pay (on|at) delivery/.test(t)) return { payment: "cod" };
  return {};
}

export function findAmount(text: string): number | undefined {
  const ctx = text.match(
    new RegExp(String.raw`(?:order (?:total|value|amount)|total|amount|worth|value|grand total|paid)[^₹\d]{0,20}` + MONEY, "i"),
  );
  if (ctx) return toPaise(ctx[1]);
  const any = text.match(new RegExp(MONEY, "i"));
  return any ? toPaise(any[1]) : undefined;
}

export function findAwb(text: string, courierKnown = false): string | undefined {
  const labelled = text.match(
    /\b(?:awb|waybill|air ?way ?bill|tracking (?:id|no|number|#|code)|track(?:ing)? id|shipment (?:id|no|number)|consignment (?:no|number|id)|docket (?:no|number))\b(?:\s*(?:no\.?|number|is|#))?[\s.:#-]*([A-Z0-9]{8,22})\b/i,
  );
  if (labelled && /\d/.test(labelled[1])) return labelled[1].toUpperCase();
  const indiaPost = text.match(/\b([A-Z]{2}\d{9}IN)\b/);
  if (indiaPost) return indiaPost[1];
  for (const url of text.match(URL_RE) ?? []) {
    const q = url.match(/[?&](?:awb|waybill|tracking_?(?:id|no|number)?|trackingid|track)=([A-Z0-9]{8,22})/i);
    if (q) return q[1].toUpperCase();
  }
  if (courierKnown) {
    // A long bare number next to a courier name is almost always the AWB.
    // Phone numbers (10 digits starting 6-9) are skipped.
    for (const m of text.matchAll(/(?<![\d.,₹])(\d{10,16})(?![\d.,])/g)) {
      if (m[1].length === 10 && /^[6-9]/.test(m[1])) continue;
      return m[1];
    }
  }
  return undefined;
}

export function findOrderRef(text: string): string | undefined {
  const amazon = text.match(/\b(\d{3}-\d{7}-\d{7})\b/);
  if (amazon) return amazon[1];
  const flipkart = text.match(/\b(OD\d{12,22})\b/);
  if (flipkart) return flipkart[1];
  const generic = text.match(/\border\s*(?:id|no\.?|number|ref(?:erence)?)?\s*[:#]?\s*#?\s*([A-Z0-9][A-Z0-9-]{2,24})\b/i);
  if (generic && /\d/.test(generic[1])) return generic[1].toUpperCase();
  return undefined;
}

export function findOtp(text: string): string | undefined {
  if (!/\botp\b|one.time.password|delivery (code|pin)|\bpin\b|secure code|verification code/i.test(text)) return undefined;
  const m =
    text.match(/(?:otp|password|code|pin)\D{0,25}?\b(\d{4,6})\b/i) ??
    text.match(/\b(\d{4,6})\b\s*(?:is|as) (?:the|your)? ?(?:otp|delivery code|pin)/i);
  return m?.[1];
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function findTrackingUrl(text: string): string | undefined {
  for (const url of text.match(URL_RE) ?? []) {
    const clean = url.replace(/[.,;:!]+$/, "");
    const host = hostOf(clean);
    if (host && (isOfficial(host) || TRACKING_HOSTS.test(host + clean))) return clean;
  }
  return undefined;
}

/** Real domains of couriers and shops. A courier text linking anywhere else is a warning sign. */
const OFFICIAL_DOMAINS = [
  "indiapost.gov.in", "delhivery.com", "dlv.li", "bluedart.com", "xpressbees.com", "ecomexpress.in", "shadowfax.in",
  "dtdc.in", "dtdc.com", "ekartlogistics.com", "ekart.com", "amazon.in", "amazon.com", "amzn.in", "amzn.to", "amzn.eu",
  "flipkart.com", "fkrt.it", "fkrt.co", "fkrt.cc", "myntra.com", "myntr.it", "meesho.com", "msho.in", "ajio.com",
  "nykaa.com", "shiprocket.co", "shiprocket.in", "shrsl.com", "clickpost.ai", "clickpost.in", "shipway.com",
  "pickrr.com", "nimbuspost.com", "valmo.in", "gokwik.co", "shopflo.co", "track.aftership.com",
];

function isOfficial(host: string): boolean {
  return OFFICIAL_DOMAINS.some((d) => host === d || host.endsWith("." + d));
}

const SCAM_ASK =
  /(incomplete|update|wrong|invalid|unclear|verify) (your |the )?(delivery )?address|re-?delivery (fee|charge)|address (could not|couldn't) be (found|verified)|(pay|paying) (a |the )?(small |nominal |pending )?(fee|charge|duty)|held at (our |the )?(warehouse|hub|customs)|customs (duty|clearance fee)|will be returned within \d+ ?(hours|hrs)/i;

/**
 * Flags texts that look like the fake India Post / courier messages common in India:
 * they ask you to update an address or pay a small fee, and link to a site that isn't the courier's.
 */
export function findWarning(text: string): string | undefined {
  if (!SCAM_ASK.test(text)) return undefined;
  const hosts = (text.match(URL_RE) ?? []).map(hostOf).filter((h): h is string => Boolean(h));
  const strange = hosts.find((h) => !isOfficial(h));
  if (strange || hosts.length === 0) {
    return strange
      ? `Looks like a delivery scam: it asks for an address update or a fee and links to ${strange}, which is not an official courier site.`
      : "Looks like a delivery scam: real couriers don't ask you to pay a fee or update your address by text.";
  }
  return undefined;
}

function cleanName(s: string): string {
  return s.replace(/\s+/g, " ").replace(/^[\s"'“‘]+|[\s"'”’.,:;!-]+$/g, "").trim();
}

export function findProduct(text: string): string | undefined {
  const patterns = [
    /\border\s+(?:id\s*|no\.?\s*|number\s*|#\s*)?[A-Z0-9-]{6,}\s+(?:for|of)\s+["“']?([^\n"”']{3,90}?)["”']?(?=\s+(?:has|have|is|are|was|were|will|worth|of (?:rs|inr|₹)|for (?:rs|inr|₹))\b|[.,;\n]|$)/i,
    /(?:order (?:for|of)|item\s*:|product\s*:|items? ordered\s*:)\s*["“']?([^\n"”']{3,90}?)["”']?(?=\s+(?:has|have|is|are|was|were|worth|of (?:rs|inr|₹)|for (?:rs|inr|₹)|with|from|will|placed)\b|[.,;\n]|$)/i,
    /\byour\s+["“']?([^\n"”']{3,90}?)["”']?\s+(?:has been|have been|is|are|was|were|will be)\s+(?:shipped|dispatched|delivered|out for delivery|packed|on (?:its|the) way|picked up|in transit)/i,
    /\b(?:package|parcel|shipment|order)\s+(?:with|containing)\s+["“']?([^\n"”']{3,90}?)["”']?(?=\s+(?:has|have|is|are|was|were|will|from|worth)\b|[.,;\n]|$)/i,
    /["“]([^"”\n]{3,90})["”]/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const name = cleanName(m[1]);
    if (name.length < 3 || GENERIC_PRODUCT.test(name)) continue;
    if (/^(amazon|flipkart|myntra|meesho|ajio|nykaa)\s+(order|package|shipment)s?$/i.test(name)) continue;
    if (COURIERS.some((c) => c.re.test(name)) && name.split(" ").length <= 3) continue;
    if (/https?:|otp|\d{8,}/i.test(name)) continue;
    // "Myntra order 1234567-8901234" or "Amazon package" is a reference, not a product.
    if (/\b(orders?|package|parcel|shipment|consignment)\b/i.test(name) && (/\d{4,}/.test(name) || name.split(" ").length <= 3)) continue;
    return name;
  }
  return undefined;
}

/** Brand name from "Your Nike order", "from Bewakoof", or an email display name like "Nike India <orders@nike.com>". */
export function findBrand(text: string, sender?: string): string | undefined {
  if (sender && sender.includes("@")) {
    const display = sender.match(/^\s*"?([^"<]+?)"?\s*</)?.[1];
    if (display) {
      const name = cleanName(display.replace(/\b(orders?|no-?reply|support|team|care|updates?|notifications?|store|shop|official)\b/gi, ""));
      if (name.length >= 2 && !NOT_A_BRAND.test(name)) return name;
    }
    const domain = sender.match(/@([a-z0-9-]+)\./i)?.[1];
    if (domain && !/gmail|yahoo|outlook|hotmail|mail|shopify|shiprocket|gokwik|klaviyo|sendgrid|amazonses/i.test(domain)) {
      return domain.charAt(0).toUpperCase() + domain.slice(1);
    }
  }
  const your = text.match(/\b[Yy]our\s+([A-Z][\w&'.]*(?:\s+[A-Z][\w&'.]*){0,2})\s+(?:order|package|parcel|shipment)\b/);
  if (your && !NOT_A_BRAND.test(your[1]) && !COURIERS.some((c) => c.re.test(your[1]))) return cleanName(your[1]);
  const shopping = text.match(/\b(?:shopping|ordering|buying)\s+(?:with|at|on)\s+([A-Z][\w&'.]*(?:\s+[A-Z][\w&'.]*){0,3})/);
  if (shopping && !NOT_A_BRAND.test(shopping[1]) && !COURIERS.some((c) => c.re.test(shopping[1]))) return cleanName(shopping[1]);
  const from = text.match(/\b(?:from|by|seller:?)\s+([A-Z][\w&'.]*(?:\s+[A-Z][\w&'.]*){0,3})/);
  if (from && !NOT_A_BRAND.test(from[1]) && !COURIERS.some((c) => c.re.test(from[1]))) return cleanName(from[1]);
  return undefined;
}

/** Reads everything the rules can find in one message. */
export function parseWithRules(msg: IncomingMessage, today: string): Parsed {
  const text = [msg.title, msg.text].filter(Boolean).join("\n");
  if (!isRelevant(msg)) return { relevant: false, via: "rules" };

  const courier = COURIERS.find((c) => c.re.test(text) || c.re.test(msg.sender ?? ""))?.name;
  const orderRef = findOrderRef(text);
  // Order numbers give the shop away even when its name isn't in the text.
  const shop =
    SHOPS.find((s) => s.re.test(text) || s.re.test(msg.sender ?? ""))?.name ??
    (orderRef && /^OD\d{12,}$/.test(orderRef) ? "Flipkart" : orderRef && /^\d{3}-\d{7}-\d{7}$/.test(orderRef) ? "Amazon" : undefined);
  const { payment, codAmount } = findPayment(text);
  const brand = findBrand(text, msg.sender);

  const parsed: Parsed = {
    relevant: true,
    via: "rules",
    status: detectStatus(text),
    courier,
    shop,
    brand: brand && shop && brand.toLowerCase() === shop.toLowerCase() ? undefined : brand,
    product: findProduct(text),
    orderRef,
    awb: findAwb(text, Boolean(courier)),
    trackingUrl: findTrackingUrl(text),
    amount: findAmount(text),
    payment,
    codAmount,
    eta: parseEta(text, today),
    otp: findOtp(text),
    warning: findWarning(text),
  };
  if (parsed.awb && parsed.orderRef === parsed.awb) parsed.orderRef = undefined;
  if (parsed.otp && (parsed.awb?.includes(parsed.otp) || parsed.orderRef?.includes(parsed.otp))) {
    // Make sure the OTP isn't just a slice of a tracking or order number.
    const again = findOtp(text.replace(parsed.awb ?? "\u0000", " ").replace(parsed.orderRef ?? "\u0000", " "));
    parsed.otp = again;
  }
  if (parsed.status === "out_for_delivery" && !parsed.eta) parsed.eta = today;
  return parsed;
}

/** True when the rules found too little and an AI read would help. */
export function needsAi(p: Parsed, msg: IncomingMessage): boolean {
  if (!p.relevant) return false;
  if (msg.channel === "email" || msg.channel === "screenshot") return !p.product || !p.status || !(p.awb || p.orderRef);
  return !p.status && !p.otp;
}
