import { mergeOrders, splitLatest } from "./actions";
import { buildDigest } from "./digest";
import { chatLine, oneLine, plain, rupees, titleOf } from "./format";
import { ingest, offsetOf, type IngestResult } from "./pipeline";
import { Store } from "./store";
import type { AiImage } from "./parsers/ai";
import type { Env, Order } from "./types";

/**
 * The WhatsApp bot, on Meta's official WhatsApp Cloud API.
 *
 * WhatsApp's one big rule: a bot may send normal messages only within 24 hours of your last message to it.
 * Outside that window it may only send a pre-approved template. So every outgoing message goes through
 * deliver(), which sends it normally when the window is open, and otherwise keeps it in the outbox and
 * (if you set up a template) sends a one-line template saying there's an update. The full text follows
 * as soon as you reply or tap "Show details".
 */

/** A little under 24 hours, so a message never lands just after the window shuts. */
const WINDOW_MS = 24 * 3_600_000 - 15 * 60_000;
/** Meta's error for "the 24-hour window is closed". */
const WINDOW_CLOSED = 131047;

export type Button = { id: string; title: string };

export const digits = (s: string) => s.replace(/\D/g, "");

export function allowedNumbers(env: Env): string[] {
  return (env.WHATSAPP_ALLOWED_NUMBERS ?? "").split(",").map(digits).filter(Boolean);
}

export const pageUrlOf = (env: Env, origin = "") => env.PUBLIC_URL || (origin ? `${origin}/` : "");

// ---------------------------------------------------------------- Meta Graph API

async function graph(env: Env, path: string, body?: unknown): Promise<{ ok: boolean; code?: number; data: Record<string, unknown> }> {
  const base = env.WHATSAPP_API_BASE ?? "https://graph.facebook.com";
  const res = await fetch(`${base}/${env.WHATSAPP_API_VERSION ?? "v25.0"}/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const code = (data.error as { code?: number } | undefined)?.code;
  if (!res.ok) console.error("whatsapp", res.status, JSON.stringify(data.error ?? data).slice(0, 500));
  return { ok: res.ok, code, data };
}

const configured = (env: Env) => Boolean(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID);

/** Sends a normal (free-form) message right now. Only works inside the 24-hour window. */
async function sendNow(env: Env, to: string, text: string, buttons?: Button[]): Promise<{ ok: boolean; code?: number }> {
  const path = `${env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  // Button messages hold at most 1024 characters, so a long one goes as text with the buttons after it.
  if (buttons && text.length > 1024) {
    const first = await sendNow(env, to, text);
    if (!first.ok) return first;
    return sendNow(env, to, "Is that right?", buttons);
  }
  const body = buttons
    ? {
        ...base,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text },
          action: { buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })) },
        },
      }
    : { ...base, type: "text", text: { body: text.slice(0, 4096), preview_url: false } };
  return graph(env, path, body);
}

/** Sends your approved template with a one-line summary in its {{1}}. */
async function sendTemplate(env: Env, to: string, summary: string): Promise<boolean> {
  const r = await graph(env, `${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: {
      name: env.WHATSAPP_TEMPLATE,
      language: { code: env.WHATSAPP_TEMPLATE_LANG ?? "en" },
      components: [{ type: "body", parameters: [{ type: "text", text: oneLine(summary) }] }],
    },
  });
  return r.ok;
}

export type Delivery = "sent" | "template" | "queued" | "skipped" | "failed";

/**
 * Sends `text` to one number, respecting the 24-hour window.
 * `summary` is the one-line version used in the template; `ifOpen` skips the message entirely when the window is shut.
 */
export async function deliver(
  env: Env,
  to: string,
  text: string,
  opts: { buttons?: Button[]; summary?: string; ifOpen?: boolean; now?: string } = {},
): Promise<Delivery> {
  if (!configured(env)) return "skipped";
  const store = new Store(env.DB);
  const now = opts.now ?? new Date().toISOString();
  const last = await store.lastInbound(to);
  if (last && Date.parse(now) - Date.parse(last) < WINDOW_MS) {
    const r = await sendNow(env, to, text, opts.buttons);
    if (r.ok) return "sent";
    if (r.code !== WINDOW_CLOSED) return "failed";
  }
  if (opts.ifOpen) return "skipped";
  await store.queue(to, text, now);
  if (env.WHATSAPP_TEMPLATE && (await sendTemplate(env, to, opts.summary ?? text))) return "template";
  return "queued";
}

/** Sends to everyone on the allowed list (the household). */
export async function broadcast(env: Env, text: string, opts: Parameters<typeof deliver>[3] = {}): Promise<void> {
  for (const to of allowedNumbers(env)) await deliver(env, to, text, opts);
}

/** A reply to someone who just wrote, so the window is open by definition. */
const reply = (env: Env, to: string, text: string, buttons?: Button[]) => deliver(env, to, text, { buttons });

const reviewButtons = (o: Order): Button[] => [
  { id: `ok:${o.id}`, title: "✓ Same parcel" },
  { id: `split:${o.id}`, title: "✗ Separate" },
];

// ---------------------------------------------------------------- Alerts from the phone and Gmail

/**
 * Tells the household about a message that matters: a parcel out for delivery, a failed attempt,
 * a scam, or a guess to check. New orders and deliveries aren't announced; they show in the
 * morning message and on the page, so WhatsApp doesn't buzz for every email.
 */
export async function notify(env: Env, r: IngestResult): Promise<void> {
  if (r.outcome === "warning" && r.parsed?.warning) {
    const w = plain(r.parsed.warning);
    await broadcast(env, `⚠️ *Careful*\n${w}\nDon't open the link or pay anything.`, { summary: `Possible scam text: ${w}` });
    return;
  }
  if (!r.order || !r.parsed) return;
  const o = r.order;
  if (r.guess) {
    await broadcast(env, `🤔 Is this the same parcel?\n\n${chatLine(o, { asking: true })}\n\n_Matched because: ${plain(r.reason ?? "")}_`, {
      buttons: reviewButtons(o),
      summary: `Please check order #${o.id}, ${titleOf(o)}: a courier text was matched to it by a guess`,
    });
    return;
  }
  if (!r.statusChanged) return;
  if (o.status === "out_for_delivery") {
    const due = o.payment === "cod" && !o.paid ? `, COD ${rupees(o.cod_amount ?? o.amount)}` : "";
    await broadcast(env, `🚚 *Out for delivery*\n\n${chatLine(o)}`, { summary: `Out for delivery: ${titleOf(o)}${due}${o.otp ? `, OTP ${o.otp}` : ""}` });
  } else if (o.status === "failed") {
    await broadcast(env, `❗ *Delivery failed*\n\n${chatLine(o)}${o.tracking_url ? `\n\nReschedule: ${o.tracking_url}` : ""}`, {
      summary: `Delivery failed: ${titleOf(o)}`,
    });
  }
}

// ---------------------------------------------------------------- Incoming webhook

export interface WaMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type?: string; caption?: string };
  interactive?: { type: string; button_reply?: { id: string; title: string } };
  button?: { payload?: string; text?: string };
  context?: { forwarded?: boolean; frequently_forwarded?: boolean };
}

interface WaWebhook {
  entry?: { changes?: { field?: string; value?: { metadata?: { phone_number_id?: string }; messages?: WaMessage[] } }[] }[];
}

/** Pulls the messages for this bot's number out of Meta's webhook body. */
export function messagesOf(body: unknown, phoneNumberId?: string): WaMessage[] {
  const out: WaMessage[] = [];
  for (const entry of (body as WaWebhook)?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      if (!v?.messages) continue;
      if (phoneNumberId && v.metadata?.phone_number_id && v.metadata.phone_number_id !== phoneNumberId) continue;
      out.push(...v.messages);
    }
  }
  return out;
}

/** Checks Meta's X-Hub-Signature-256 header: an HMAC-SHA256 of the raw body, keyed with your App secret. */
export async function validSignature(raw: Uint8Array, header: string | null, appSecret: string | undefined): Promise<boolean> {
  if (!header?.startsWith("sha256=") || !appSecret) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, raw));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7).toLowerCase();
  if (given.length !== hex.length) return false;
  let diff = 0; // constant-time compare
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/** Handles one webhook call from Meta. */
export async function handleWebhook(env: Env, body: unknown, pageUrl: string): Promise<void> {
  const allowed = allowedNumbers(env);
  const store = new Store(env.DB);
  for (const msg of messagesOf(body, env.WHATSAPP_PHONE_NUMBER_ID)) {
    const from = digits(msg.from);
    // Only the numbers you listed are served. Everyone else gets no answer at all.
    if (!allowed.includes(from)) {
      console.log("whatsapp: ignored a message from a number that isn't in WHATSAPP_ALLOWED_NUMBERS");
      continue;
    }
    const sentAt = new Date(Number(msg.timestamp) * 1000 || Date.now()).toISOString();
    if (!(await store.firstTime(msg.id, sentAt))) continue;
    await store.touchContact(from, sentAt);

    // Anything that waited while the window was shut goes out first.
    const waiting = await store.takeQueued(from);
    if (waiting.length) await reply(env, from, joinQueued(waiting));

    if (msg.type === "button") {
      // The "Show details" button on the template. The waiting updates were just sent above.
      if (!waiting.length) await reply(env, from, "Nothing new since then. Reply *today* for today's deliveries.");
      continue;
    }
    await handleMessage(env, from, msg, pageUrl);
  }
}

export function joinQueued(texts: string[]): string {
  const head = texts.length === 1 ? "" : `📬 *${texts.length} updates while you were away*\n\n`;
  const joined = head + texts.join("\n\n— — —\n\n");
  return joined.length > 4096 ? joined.slice(0, 4000) + "\n\n…more on your page." : joined;
}

const HELP = `*Doorstep* keeps track of everything you've ordered.

Forward me any order message, email text, tracking link or screenshot and I'll file it.

*today* – what's arriving today and the cash to keep ready
*list* – everything on the way
*paid 12* – mark COD order #12 as paid
*got 12* – mark #12 as delivered
*for 12 Mom* – say who #12 is for
*merge 12 15* – #15 is the same parcel as #12
*drop 12* – delete #12
*fix* – orders matched by a guess
*page* – link to your web page`;

async function handleMessage(env: Env, from: string, msg: WaMessage, pageUrl: string): Promise<void> {
  if (msg.type === "interactive" && msg.interactive?.button_reply) return handleButton(env, from, msg.interactive.button_reply.id);

  const text = (msg.text?.body ?? msg.image?.caption ?? "").trim();
  if (msg.type === "text") {
    const command = parseCommand(text);
    if (command) return handleCommand(env, from, command, pageUrl);
  }

  let image: AiImage | undefined;
  if (msg.type === "image" && msg.image) {
    if (!env.ANTHROPIC_API_KEY) {
      await reply(env, from, "Reading screenshots needs AI. Add an ANTHROPIC_API_KEY, or forward the message text instead.");
      return;
    }
    image = await downloadMedia(env, msg.image.id);
    if (!image) {
      await reply(env, from, "I couldn't open that picture. Try sending it again.");
      return;
    }
  } else if (msg.type !== "text") {
    if (msg.type === "document") await reply(env, from, "I can't read files yet. Send a screenshot or forward the text instead.");
    else if (msg.type === "audio" || msg.type === "video") await reply(env, from, "I can read text and screenshots. Reply *help* to see what I can do.");
    return; // stickers, reactions, locations: nothing to do
  }
  if (!text && !image) return;

  const result = await ingest(env, { channel: image ? "screenshot" : "whatsapp", text, receivedAt: new Date(Number(msg.timestamp) * 1000 || Date.now()).toISOString() }, image);
  if (result.outcome === "ignored") {
    await reply(env, from, "I couldn't find an order in that. Try forwarding the order confirmation or the courier's text. Reply *help* for commands.");
  } else if (result.outcome === "duplicate") {
    await reply(env, from, "Already have that one 👍");
  } else if (result.outcome === "warning") {
    await reply(env, from, `⚠️ *Careful*\n${plain(result.parsed?.warning ?? "")}\nDon't open the link or pay anything.`);
  } else {
    const o = result.order!;
    const head = result.outcome === "created" ? "📦 Added" : `🔗 Added to #${o.id} (${plain(result.reason ?? "")})`;
    await reply(env, from, `${head}\n\n${chatLine(o, { asking: result.guess })}`, result.guess ? reviewButtons(o) : undefined);
  }
}

async function downloadMedia(env: Env, mediaId: string): Promise<AiImage | undefined> {
  const info = await graph(env, mediaId);
  const url = info.data.url as string | undefined;
  if (!info.ok || !url) return undefined;
  const res = await fetch(url, { headers: { authorization: `Bearer ${env.WHATSAPP_TOKEN}` } });
  if (!res.ok) return undefined;
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const mime = String(info.data.mime_type ?? "image/jpeg");
  const mediaType = (["image/png", "image/webp", "image/gif"].includes(mime) ? mime : "image/jpeg") as AiImage["mediaType"];
  return { mediaType, base64: btoa(binary) };
}

// ---------------------------------------------------------------- Commands

export interface Command {
  cmd: string;
  args: string[];
}

const NO_ARGS = new Set(["help", "start", "hi", "hello", "menu", "today", "list", "page", "fix"]);
const NEEDS_ID = new Set(["paid", "got", "for", "drop", "fix", "merge"]);

/**
 * Reads a short typed command such as "paid 12" or "/today".
 * Anything longer or unusual is treated as a forwarded message instead, so a courier text that
 * happens to start with "Paid" is never mistaken for a command.
 */
export function parseCommand(text: string): Command | null {
  const t = text.trim();
  if (!t || t.length > 60 || t.includes("\n")) return null;
  const m = t.match(/^\/?([a-z]+)(?:\s+(.*))?$/i);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const args = (m[2] ?? "").trim().split(/\s+/).filter(Boolean).map((a, i) => (i < 2 ? a.replace(/^#/, "") : a));
  if (args.length === 0 && NO_ARGS.has(cmd)) return { cmd, args };
  if (NEEDS_ID.has(cmd) && /^\d+$/.test(args[0] ?? "")) {
    if (cmd === "merge" && !/^\d+$/.test(args[1] ?? "")) return null;
    if (cmd !== "for" && cmd !== "merge" && args.length > 1) return null;
    return { cmd, args };
  }
  return null;
}

async function handleCommand(env: Env, from: string, { cmd, args }: Command, pageUrl: string): Promise<void> {
  const store = new Store(env.DB);
  const now = new Date().toISOString();
  const say = (text: string, buttons?: Button[]) => reply(env, from, text, buttons);
  const id = Number(args[0]);
  const need = async () => {
    const o = await store.get(id);
    if (!o) await say(`No order #${id}. Reply *list* to see the numbers.`);
    return o;
  };

  switch (cmd) {
    case "today":
      await say(buildDigest(await store.active(), now, offsetOf(env), pageUrl, { always: true }));
      return;
    case "list": {
      const all = await store.active();
      await say(all.length ? all.map((o) => chatLine(o)).join("\n\n") : "Nothing on the way right now.");
      return;
    }
    case "paid": {
      const o = await need();
      if (!o) return;
      await store.update(o.id, { paid: 1 }, now);
      await say(`Marked #${o.id} as paid. ${rupees(o.cod_amount ?? o.amount)} off today's cash.`);
      return;
    }
    case "got": {
      const o = await need();
      if (!o) return;
      await store.update(o.id, { status: "delivered" }, now);
      await say(`✅ #${o.id} marked delivered.`);
      return;
    }
    case "for": {
      const o = await need();
      if (!o) return;
      const who = args.slice(1).join(" ").trim();
      await store.update(o.id, { owner: who || null }, now);
      await say(who ? `#${o.id} is for ${plain(who)}.` : `Cleared who #${o.id} is for.`);
      return;
    }
    case "drop": {
      const o = await need();
      if (!o) return;
      await store.delete(o.id);
      await say(`Deleted #${o.id}.`);
      return;
    }
    case "merge": {
      const a = await store.get(Number(args[0]));
      const b = await store.get(Number(args[1]));
      if (!a || !b || a.id === b.id) {
        await say("Reply *merge 12 15* to fold order #15 into #12. Reply *list* to see the numbers.");
        return;
      }
      const merged = await mergeOrders(env.DB, a, b, now);
      await say(`Merged #${b.id} into #${a.id}.\n\n${chatLine(merged)}`);
      return;
    }
    case "fix": {
      if (args.length) {
        const o = await need();
        if (o) await say(`${chatLine(o, { asking: true })}\n\nIs this all one parcel?`, reviewButtons(o));
        return;
      }
      const guessed = (await store.active()).filter((o) => o.needs_review);
      if (!guessed.length) {
        await say("Nothing to check. Every order was matched by its tracking or order number.");
        return;
      }
      for (const o of guessed.slice(0, 5)) await say(`${chatLine(o, { asking: true })}\n\nIs this all one parcel?`, reviewButtons(o));
      return;
    }
    case "page":
      await say(pageUrl ? `Your page: ${pageUrl}` : "Set PUBLIC_URL to your worker's address to get a page link here.");
      return;
    default:
      await say(HELP);
  }
}

async function handleButton(env: Env, from: string, buttonId: string): Promise<void> {
  const store = new Store(env.DB);
  const [action, idText] = buttonId.split(":");
  const o = await store.get(Number(idText));
  const now = new Date().toISOString();
  if (!o) {
    await reply(env, from, "That order is gone (merged or deleted).");
  } else if (action === "ok") {
    await store.update(o.id, { needs_review: 0 }, now);
    await reply(env, from, `Thanks. #${o.id} stays as one parcel.`);
  } else if (action === "split") {
    const fresh = await splitLatest(env.DB, o, now);
    await reply(env, from, fresh ? `Split off as #${fresh.id}.\n\n${chatLine(fresh)}` : `Couldn't split #${o.id}.`);
  }
}
