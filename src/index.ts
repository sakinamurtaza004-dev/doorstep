import { splitLatest } from "./actions";
import { buildDigest } from "./digest";
import { renderPage } from "./page";
import { ingest, offsetOf } from "./pipeline";
import { Store } from "./store";
import { handleUpdate, notify, send } from "./telegram";
import type { Channel, Env, IncomingMessage } from "./types";

const COOKIE = "doorstep";

function sameSecret(a: string | null | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}

function tokenFrom(req: Request, url: URL): string | null {
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
  return url.searchParams.get("token") ?? url.searchParams.get("key");
}

function cookieToken(req: Request): string | null {
  const m = (req.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const redirect = (to: string, headers: Record<string, string> = {}) => new Response(null, { status: 303, headers: { location: to, ...headers } });

const CHANNELS: Channel[] = ["sms", "notification", "email", "telegram", "screenshot"];

/**
 * Accepts the JSON that SMS-forwarder apps, MacroDroid and the Gmail script send.
 * Field names are flexible: sender/from, text/message/body, title/subject.
 */
function toMessages(body: unknown): IncomingMessage[] {
  const list = Array.isArray(body) ? body : body && typeof body === "object" && Array.isArray((body as { messages?: unknown }).messages)
    ? (body as { messages: unknown[] }).messages
    : [body];
  const out: IncomingMessage[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const str = (...keys: string[]) => keys.map((k) => r[k]).find((v) => typeof v === "string" && v.trim() !== "") as string | undefined;
    const text = str("text", "message", "body", "content");
    if (!text) continue;
    const channel = str("channel") as Channel | undefined;
    const stamp = r.receivedAt ?? r.sentStamp ?? r.receivedStamp ?? r.timestamp;
    const when = typeof stamp === "number" ? new Date(stamp > 1e12 ? stamp : stamp * 1000) : typeof stamp === "string" ? new Date(stamp) : new Date();
    out.push({
      channel: channel && CHANNELS.includes(channel) ? channel : "sms",
      sender: str("sender", "from", "app", "package"),
      title: str("title", "subject"),
      text: text.slice(0, 20_000),
      receivedAt: isNaN(when.getTime()) ? new Date().toISOString() : when.toISOString(),
    });
  }
  return out;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const pageUrl = `${url.origin}/`;

    if (url.pathname === "/health") return new Response("ok");

    // Messages from the phone (SMS / notifications) and the Gmail script.
    if (url.pathname === "/ingest" && req.method === "POST") {
      if (!sameSecret(tokenFrom(req, url), env.ACCESS_TOKEN)) return json({ error: "unauthorized" }, 401);
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return json({ error: "send JSON" }, 400);
      }
      const results = [];
      for (const msg of toMessages(body)) {
        const r = await ingest(env, msg);
        ctx.waitUntil(notify(env, r));
        results.push({ outcome: r.outcome, order: r.order?.id, reason: r.reason });
      }
      return json({ results });
    }

    // Telegram bot.
    if (url.pathname === "/telegram" && req.method === "POST") {
      if (!sameSecret(req.headers.get("x-telegram-bot-api-secret-token"), env.TELEGRAM_WEBHOOK_SECRET)) return new Response("forbidden", { status: 403 });
      const update = await req.json();
      ctx.waitUntil(handleUpdate(env, update as Parameters<typeof handleUpdate>[1], pageUrl).catch((e) => console.error("telegram", e)));
      return new Response("ok");
    }

    // One-time helper: points the Telegram bot at this service.
    if (url.pathname === "/setup/telegram") {
      if (!sameSecret(tokenFrom(req, url), env.ACCESS_TOKEN)) return json({ error: "unauthorized" }, 401);
      if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return json({ error: "set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET first" }, 400);
      const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `${url.origin}/telegram`, secret_token: env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ["message", "callback_query"] }),
      });
      return json(await res.json());
    }

    // The web page. Open it once as /?key=YOUR_ACCESS_TOKEN; a cookie keeps you signed in after that.
    if (url.pathname === "/" && req.method === "GET") {
      const key = url.searchParams.get("key");
      if (key) {
        if (!sameSecret(key, env.ACCESS_TOKEN)) return new Response("Wrong key", { status: 401 });
        return redirect("/", {
          "set-cookie": `${COOKIE}=${encodeURIComponent(key)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000`,
        });
      }
      if (!sameSecret(cookieToken(req), env.ACCESS_TOKEN)) {
        return new Response("Open this page once with ?key=YOUR_ACCESS_TOKEN to sign in.", { status: 401 });
      }
      const store = new Store(env.DB);
      const html = renderPage(await store.active(), await store.recentDone(), new Date().toISOString(), offsetOf(env));
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }

    // Buttons on the web page.
    const action = url.pathname.match(/^\/orders\/(\d+)\/(paid|delivered|confirm|split)$/);
    if (action && req.method === "POST") {
      if (!sameSecret(cookieToken(req), env.ACCESS_TOKEN)) return new Response("unauthorized", { status: 401 });
      const store = new Store(env.DB);
      const order = await store.get(Number(action[1]));
      const now = new Date().toISOString();
      if (order) {
        if (action[2] === "paid") await store.update(order.id, { paid: 1 }, now);
        if (action[2] === "delivered") await store.update(order.id, { status: "delivered" }, now);
        if (action[2] === "confirm") await store.update(order.id, { needs_review: 0 }, now);
        if (action[2] === "split") await splitLatest(env.DB, order, now);
      }
      return redirect("/");
    }

    return new Response("Not found", { status: 404 });
  },

  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    const store = new Store(env.DB);
    const now = new Date(event.scheduledTime).toISOString();
    if (event.cron === "30 21 * * *") {
      await store.cleanup(now);
      return;
    }
    const text = buildDigest(await store.active(), now, offsetOf(env), env.PUBLIC_URL ?? "");
    if (text) await send(env, text);
  },
} satisfies ExportedHandler<Env>;
