export type Channel = "sms" | "notification" | "email" | "whatsapp" | "screenshot";

export type Status =
  | "ordered"
  | "shipped"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "failed"
  | "returned"
  | "cancelled";

/** How far along each status is. A message never moves an order backwards, except failed. */
export const STATUS_RANK: Record<Status, number> = {
  ordered: 0,
  shipped: 1,
  in_transit: 2,
  failed: 3,
  out_for_delivery: 4,
  delivered: 5,
  returned: 6,
  cancelled: 6,
};

export type Payment = "cod" | "prepaid" | "unknown";

/** One incoming message, as the phone, Gmail script or WhatsApp sent it. */
export interface IncomingMessage {
  channel: Channel;
  sender?: string;
  /** Email subject or notification title, if any. */
  title?: string;
  text: string;
  receivedAt: string; // ISO timestamp
}

/** What could be read from one message. Every field is optional. */
export interface Parsed {
  relevant: boolean;
  status?: Status;
  brand?: string;
  product?: string;
  shop?: string;
  orderRef?: string;
  awb?: string;
  courier?: string;
  trackingUrl?: string;
  amount?: number; // paise
  codAmount?: number; // paise
  payment?: Payment;
  eta?: string; // YYYY-MM-DD
  otp?: string;
  /** Set when the message looks like a scam. */
  warning?: string;
  /** "rules" or "ai" */
  via: "rules" | "ai";
}

export interface Order {
  id: number;
  brand: string | null;
  product: string | null;
  shop: string | null;
  order_ref: string | null;
  awb: string | null;
  courier: string | null;
  tracking_url: string | null;
  amount: number | null;
  payment: Payment;
  cod_amount: number | null;
  paid: number;
  status: Status;
  eta: string | null;
  otp: string | null;
  otp_at: string | null;
  owner: string | null;
  hidden: number;
  needs_review: number;
  created_at: string;
  updated_at: string;
}

export interface Env {
  DB: D1Database;
  ACCESS_TOKEN: string;
  /** Permanent access token of a Meta system user with WhatsApp permissions. */
  WHATSAPP_TOKEN?: string;
  /** The bot's "Phone number ID" from the WhatsApp page of your Meta app (not the phone number itself). */
  WHATSAPP_PHONE_NUMBER_ID?: string;
  /** Your Meta app's App secret. Used to check that webhook calls really come from Meta. */
  WHATSAPP_APP_SECRET?: string;
  /** Any string you choose; typed into Meta's webhook settings once so Meta can confirm the address. */
  WHATSAPP_VERIFY_TOKEN?: string;
  /** Numbers allowed to use the bot, with country code, comma-separated: 919876543210,919812345678. All of them get the alerts. */
  WHATSAPP_ALLOWED_NUMBERS?: string;
  /** Name of your approved utility template, used when the 24-hour window is closed. Optional. */
  WHATSAPP_TEMPLATE?: string;
  WHATSAPP_TEMPLATE_LANG?: string;
  WHATSAPP_API_VERSION?: string;
  /** Only for local testing against a fake Graph API. */
  WHATSAPP_API_BASE?: string;
  ANTHROPIC_API_KEY?: string;
  AI_MODEL?: string;
  TIMEZONE_OFFSET_MINUTES?: string;
  /** Your worker's address, e.g. https://doorstep.you.workers.dev/ — shown in the morning message. */
  PUBLIC_URL?: string;
}
