import type { IncomingMessage, Order, Parsed } from "./types";

const ORDER_COLUMNS = [
  "brand", "product", "shop", "order_ref", "awb", "courier", "tracking_url", "amount", "payment", "cod_amount", "paid",
  "status", "eta", "otp", "otp_at", "owner", "hidden", "needs_review", "created_at", "updated_at",
] as const;

export class Store {
  constructor(private db: D1Database) {}

  /** Open orders, plus orders delivered or closed in the last 7 days (late messages still find them). */
  async candidates(now: string): Promise<Order[]> {
    const weekAgo = new Date(new Date(now).getTime() - 7 * 86_400_000).toISOString();
    const { results } = await this.db
      .prepare(
        `SELECT * FROM orders
         WHERE status NOT IN ('delivered','returned','cancelled') OR updated_at >= ?
         ORDER BY updated_at DESC LIMIT 300`,
      )
      .bind(weekAgo)
      .all<Order>();
    return results;
  }

  async get(id: number): Promise<Order | null> {
    return this.db.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first<Order>();
  }

  async create(o: Omit<Order, "id">): Promise<Order> {
    const cols = ORDER_COLUMNS.join(", ");
    const marks = ORDER_COLUMNS.map(() => "?").join(", ");
    const row = await this.db
      .prepare(`INSERT INTO orders (${cols}) VALUES (${marks}) RETURNING *`)
      .bind(...ORDER_COLUMNS.map((c) => o[c] ?? null))
      .first<Order>();
    return row!;
  }

  async update(id: number, patch: Partial<Order>, now: string): Promise<Order> {
    const keys = (Object.keys(patch) as (keyof Order)[]).filter((k) => (ORDER_COLUMNS as readonly string[]).includes(k));
    const sets = [...keys.map((k) => `${k} = ?`), "updated_at = ?"].join(", ");
    const row = await this.db
      .prepare(`UPDATE orders SET ${sets} WHERE id = ? RETURNING *`)
      .bind(...keys.map((k) => patch[k] ?? null), now, id)
      .first<Order>();
    return row!;
  }

  async delete(id: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("UPDATE events SET order_id = NULL WHERE order_id = ?").bind(id),
      this.db.prepare("DELETE FROM orders WHERE id = ?").bind(id),
    ]);
  }

  /** Records a message. Returns false if the same message was already recorded. */
  async addEvent(msg: IncomingMessage, parsed: Parsed, orderId: number | null, reason: string | null): Promise<boolean> {
    const fingerprint = await fingerprintOf(msg);
    const res = await this.db
      .prepare(
        `INSERT OR IGNORE INTO events (order_id, received_at, channel, sender, text, parsed, match_reason, fingerprint)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(orderId, msg.receivedAt, msg.channel, msg.sender ?? null, msg.text.slice(0, 4000), JSON.stringify(parsed), reason, fingerprint)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async seen(msg: IncomingMessage): Promise<boolean> {
    const row = await this.db.prepare("SELECT id FROM events WHERE fingerprint = ?").bind(await fingerprintOf(msg)).first();
    return row !== null;
  }

  async moveEvents(fromOrder: number, toOrder: number): Promise<void> {
    await this.db.prepare("UPDATE events SET order_id = ? WHERE order_id = ?").bind(toOrder, fromOrder).run();
  }

  async lastEvent(orderId: number): Promise<{ id: number; parsed: string; received_at: string } | null> {
    return this.db
      .prepare("SELECT id, parsed, received_at FROM events WHERE order_id = ? ORDER BY id DESC LIMIT 1")
      .bind(orderId)
      .first();
  }

  async active(): Promise<Order[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM orders WHERE status NOT IN ('delivered','returned','cancelled') ORDER BY COALESCE(eta, '9999') ASC, updated_at DESC")
      .all<Order>();
    return results;
  }

  async recentDone(limit = 15): Promise<Order[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM orders WHERE status IN ('delivered','returned','cancelled') ORDER BY updated_at DESC LIMIT ?")
      .bind(limit)
      .all<Order>();
    return results;
  }

  /** When this WhatsApp number last wrote to the bot (ISO), or null if never. */
  async lastInbound(waId: string): Promise<string | null> {
    const row = await this.db.prepare("SELECT last_inbound_at FROM contacts WHERE wa_id = ?").bind(waId).first<{ last_inbound_at: string }>();
    return row?.last_inbound_at ?? null;
  }

  async touchContact(waId: string, at: string): Promise<void> {
    await this.db
      .prepare("INSERT INTO contacts (wa_id, last_inbound_at) VALUES (?, ?) ON CONFLICT(wa_id) DO UPDATE SET last_inbound_at = excluded.last_inbound_at")
      .bind(waId, at)
      .run();
  }

  async queue(waId: string, text: string, at: string): Promise<void> {
    await this.db.prepare("INSERT INTO outbox (wa_id, text, created_at) VALUES (?, ?, ?)").bind(waId, text, at).run();
  }

  /** Takes every waiting update for this number, oldest first, and removes them from the outbox. */
  async takeQueued(waId: string): Promise<string[]> {
    const { results } = await this.db.prepare("DELETE FROM outbox WHERE wa_id = ? RETURNING text, id").bind(waId).all<{ text: string; id: number }>();
    return results.sort((a, b) => a.id - b.id).map((r) => r.text);
  }

  /** Records a WhatsApp message id. Returns false if it was already handled. */
  async firstTime(messageId: string, at: string): Promise<boolean> {
    const res = await this.db.prepare("INSERT OR IGNORE INTO wa_seen (id, at) VALUES (?, ?)").bind(messageId, at).run();
    return (res.meta.changes ?? 0) > 0;
  }

  /** Privacy: wipe message text 30 days after an order is closed, and drop unlinked messages after 30 days. */
  async cleanup(now: string): Promise<void> {
    const cutoff = new Date(new Date(now).getTime() - 30 * 86_400_000).toISOString();
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE events SET text = NULL WHERE text IS NOT NULL AND order_id IN
           (SELECT id FROM orders WHERE status IN ('delivered','returned','cancelled') AND updated_at < ?)`,
        )
        .bind(cutoff),
      this.db.prepare("DELETE FROM events WHERE order_id IS NULL AND received_at < ?").bind(cutoff),
      this.db.prepare("DELETE FROM outbox WHERE created_at < ?").bind(new Date(new Date(now).getTime() - 7 * 86_400_000).toISOString()),
      this.db.prepare("DELETE FROM wa_seen WHERE at < ?").bind(new Date(new Date(now).getTime() - 7 * 86_400_000).toISOString()),
      // Orders that never got past "ordered" in 60 days are almost always stale or cancelled.
      this.db
        .prepare("UPDATE orders SET status = 'cancelled' WHERE status = 'ordered' AND updated_at < ?")
        .bind(new Date(new Date(now).getTime() - 60 * 86_400_000).toISOString()),
    ]);
  }
}

/** Same sender + same text within the same minute counts as one message (phones and Gmail both resend). */
async function fingerprintOf(msg: IncomingMessage): Promise<string> {
  const minute = msg.receivedAt.slice(0, 16);
  const data = new TextEncoder().encode(`${msg.sender ?? ""}|${msg.text.trim()}|${msg.channel === "email" ? msg.title ?? "" : minute}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
