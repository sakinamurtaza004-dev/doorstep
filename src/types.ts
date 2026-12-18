export type Channel = "sms" | "notification" | "email" | "telegram" | "screenshot";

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

/** One incoming message, as the phone, Gmail script or Telegram sent it. */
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
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  ANTHROPIC_API_KEY?: string;
  AI_MODEL?: string;
  TIMEZONE_OFFSET_MINUTES?: string;
  /** Your worker's address, e.g. https://doorstep.you.workers.dev/ — shown in the morning message. */
  PUBLIC_URL?: string;
}
