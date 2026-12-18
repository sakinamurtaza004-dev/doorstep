import { escapeHtml, rupees, telegramLine, titleOf } from "./format";
import { ingest, offsetOf, type IngestResult } from "./pipeline";
import { buildDigest } from "./digest";
import { splitLatest } from "./actions";
import { Store } from "./store";
import type { AiImage } from "./parsers/ai";
import type { Env, Order } from "./types";

type Button = { text: string; callback_data: string };

interface TgMessage {
  message_id: number;
  chat: { id: number };
  date: number;
  text?: string;
  caption?: string;
  photo?: { file_id: string; width: number; height: number }[];
  forward_origin?: { type: string; sender_user_name?: string; chat?: { title?: string } };
}

interface TgUpdate {
  message?: TgMessage;
  callback_query?: { id: string; data?: string; message?: TgMessage };
}

async function api(env: Env, method: string, body: unknown): Promise<Response> {
  return fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function send(env: Env, text: string, opts: { buttons?: Button[][]; quiet?: boolean; chatId?: string | number } = {}) {
  const chatId = opts.chatId ?? env.TELEGRAM_CHAT_ID;
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return;
  await api(env, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    disable_notification: opts.quiet ?? false,
    reply_markup: opts.buttons ? { inline_keyboard: opts.buttons } : undefined,
  });
}

const reviewButtons = (o: Order): Button[][] => [[
  { text: "✓ Yes, same parcel", callback_data: `ok:${o.id}` },
  { text: "✗ No, separate", callback_data: `split:${o.id}` },
]];

/** Tells you about a message that matters: a parcel out for delivery, a failed attempt, a scam, or a guess to check. */
export async function notify(env: Env, r: IngestResult): Promise<void> {
  if (r.outcome === "warning" && r.parsed?.warning) {
    await send(env, `⚠️ <b>Careful</b>\n${escapeHtml(r.parsed.warning)}\nDon't open the link or pay anything.`);
    return;
  }
  if (!r.order || !r.parsed) return;
  const o = r.order;
  if (r.guess) {
    await send(env, `🤔 Is this the same parcel?\n\n${telegramLine(o)}\n\n<i>${escapeHtml(r.reason ?? "")}</i>`, { buttons: reviewButtons(o) });
    return;
  }
  if (!r.statusChanged) return;
  if (o.status === "out_for_delivery") await send(env, `🚚 <b>Out for delivery</b>\n\n${telegramLine(o)}`);
  else if (o.status === "failed") {
    await send(env, `❗ <b>Delivery failed</b>\n\n${telegramLine(o)}${o.tracking_url ? `\n\nReschedule: ${escapeHtml(o.tracking_url)}` : ""}`);
  } else if (o.status === "delivered") await send(env, `✅ Delivered: ${escapeHtml(titleOf(o))}`, { quiet: true });
  else if (r.outcome === "created") await send(env, `📦 New: ${telegramLine(o)}`, { quiet: true });
}

const HELP = `<b>Doorstep</b> keeps track of everything you've ordered.

Forward me any order message, email text, tracking link or screenshot and I'll file it.

/today – what's arriving today and the cash to keep ready
/list – everything on the way
/paid 12 – mark COD order #12 as paid
/got 12 – mark #12 as delivered
/for 12 Mom – say who #12 is for
/merge 12 15 – #15 is the same parcel as #12
/drop 12 – delete #12
/page – link to your web page`;

/** Handles one update from Telegram's webhook. */
export async function handleUpdate(env: Env, update: TgUpdate, pageUrl: string): Promise<void> {
  if (update.callback_query) return handleButton(env, update.callback_query);
  const msg = update.message;
  if (!msg) return;

  // Only your own chat is served. /start in any other chat just tells you the id to configure.
  if (String(msg.chat.id) !== String(env.TELEGRAM_CHAT_ID)) {
    if (msg.text?.startsWith("/start")) {
      await send(env, `Your chat id is <code>${msg.chat.id}</code>.\nSet it as TELEGRAM_CHAT_ID to start using Doorstep.`, { chatId: msg.chat.id });
    }
    return;
  }

  const text = (msg.text ?? msg.caption ?? "").trim();
  if (text.startsWith("/")) return handleCommand(env, text, pageUrl);

  let image: AiImage | undefined;
  if (msg.photo?.length) {
    if (!env.ANTHROPIC_API_KEY) {
      await send(env, "Reading screenshots needs AI. Add an ANTHROPIC_API_KEY, or forward the message text instead.");
      return;
    }
    image = await downloadPhoto(env, msg.photo[msg.photo.length - 1].file_id);
  }
  if (!text && !image) return;

  const result = await ingest(
    env,
    { channel: image ? "screenshot" : "telegram", sender: msg.forward_origin?.sender_user_name ?? msg.forward_origin?.chat?.title, text, receivedAt: new Date(msg.date * 1000).toISOString() },
    image,
  );
  if (result.outcome === "ignored") {
    await send(env, "I couldn't find an order in that. Try forwarding the order confirmation or the courier's text.");
  } else if (result.outcome === "duplicate") {
    await send(env, "Already have that one 👍", { quiet: true });
  } else if (result.outcome === "warning") {
    await notify(env, result);
  } else {
    const head = result.outcome === "created" ? "📦 Added" : `🔗 Added to #${result.order!.id} (${escapeHtml(result.reason ?? "")})`;
    await send(env, `${head}\n\n${telegramLine(result.order!)}`, { buttons: result.guess ? reviewButtons(result.order!) : undefined });
  }
}

async function downloadPhoto(env: Env, fileId: string): Promise<AiImage | undefined> {
  const info = (await (await api(env, "getFile", { file_id: fileId })).json()) as { ok: boolean; result?: { file_path: string } };
  if (!info.ok || !info.result) return undefined;
  const res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${info.result.file_path}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const path = info.result.file_path.toLowerCase();
  const mediaType = path.endsWith(".png") ? "image/png" : path.endsWith(".webp") ? "image/webp" : "image/jpeg";
  return { mediaType, base64: btoa(binary) };
}

async function handleCommand(env: Env, text: string, pageUrl: string): Promise<void> {
  const store = new Store(env.DB);
  const [cmd, ...args] = text.split(/\s+/);
  const id = Number(args[0]);
  const now = new Date().toISOString();
  const need = async () => {
    const o = Number.isInteger(id) ? await store.get(id) : null;
    if (!o) await send(env, `No order #${args[0] ?? ""}. Use /list to see the numbers.`);
    return o;
  };

  switch (cmd.split("@")[0]) {
    case "/start":
    case "/help":
      return send(env, HELP);
    case "/today":
      return send(env, buildDigest(await store.active(), now, offsetOf(env), pageUrl, { always: true }));
    case "/list": {
      const all = await store.active();
      return send(env, all.length ? all.map(telegramLine).join("\n\n") : "Nothing on the way right now.");
    }
    case "/paid": {
      const o = await need();
      if (!o) return;
      await store.update(o.id, { paid: 1 }, now);
      return send(env, `Marked #${o.id} as paid. ${rupees(o.cod_amount ?? o.amount)} off today's cash.`);
    }
    case "/got": {
      const o = await need();
      if (!o) return;
      await store.update(o.id, { status: "delivered" }, now);
      return send(env, `✅ #${o.id} marked delivered.`);
    }
    case "/for": {
      const o = await need();
      const who = args.slice(1).join(" ").trim();
      if (!o) return;
      await store.update(o.id, { owner: who || null }, now);
      return send(env, who ? `#${o.id} is for ${escapeHtml(who)}.` : `Cleared who #${o.id} is for.`);
    }
    case "/drop": {
      const o = await need();
      if (!o) return;
      await store.delete(o.id);
      return send(env, `Deleted #${o.id}.`);
    }
    case "/merge": {
      const a = await store.get(Number(args[0]));
      const b = await store.get(Number(args[1]));
      if (!a || !b || a.id === b.id) return send(env, "Use /merge 12 15 to fold order #15 into #12.");
      const patch: Partial<Order> = {};
      for (const k of ["brand", "product", "shop", "order_ref", "awb", "courier", "tracking_url", "amount", "cod_amount", "eta", "otp", "otp_at", "owner"] as const) {
        if (a[k] === null && b[k] !== null) (patch as Record<string, unknown>)[k] = b[k];
      }
      if (a.payment === "unknown") patch.payment = b.payment;
      if (b.updated_at > a.updated_at) patch.status = b.status;
      patch.needs_review = 0;
      await store.moveEvents(b.id, a.id);
      await store.delete(b.id);
      const merged = await store.update(a.id, patch, now);
      return send(env, `Merged #${b.id} into #${a.id}.\n\n${telegramLine(merged)}`);
    }
    case "/fix": {
      const o = await need();
      if (!o) return;
      return send(env, telegramLine(o), { buttons: reviewButtons(o) });
    }
    case "/page":
      return send(env, `Your page: ${escapeHtml(pageUrl)}`);
    default:
      return send(env, HELP);
  }
}

async function handleButton(env: Env, q: NonNullable<TgUpdate["callback_query"]>): Promise<void> {
  if (String(q.message?.chat.id) !== String(env.TELEGRAM_CHAT_ID)) return;
  const store = new Store(env.DB);
  const [action, idText] = (q.data ?? "").split(":");
  const o = await store.get(Number(idText));
  const now = new Date().toISOString();
  let answer = "Order not found";
  if (o && action === "ok") {
    await store.update(o.id, { needs_review: 0 }, now);
    answer = "Thanks, noted.";
  } else if (o && action === "split") {
    const fresh = await splitLatest(env.DB, o, now);
    if (fresh) answer = `Split off as #${fresh.id}.`;
  }
  await api(env, "answerCallbackQuery", { callback_query_id: q.id, text: answer });
  if (q.message) await api(env, "editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
}
