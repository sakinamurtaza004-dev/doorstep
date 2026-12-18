import { decide, newOrderFrom, patchFor } from "./match";
import { merge, parseWithAi, type AiImage } from "./parsers/ai";
import { needsAi, parseWithRules } from "./parsers/rules";
import { Store } from "./store";
import { localDate } from "./time";
import type { Env, IncomingMessage, Order, Parsed } from "./types";

export interface IngestResult {
  outcome: "ignored" | "duplicate" | "warning" | "created" | "updated";
  order?: Order;
  parsed?: Parsed;
  reason?: string;
  guess?: boolean;
  /** Set when the order's status changed with this message. */
  statusChanged?: boolean;
}

export const offsetOf = (env: Env) => Number(env.TIMEZONE_OFFSET_MINUTES ?? "330");

/** Reads one message and files it under the right order. */
export async function ingest(env: Env, msg: IncomingMessage, image?: AiImage): Promise<IngestResult> {
  const store = new Store(env.DB);
  if (await store.seen(msg)) return { outcome: "duplicate" };

  const today = localDate(msg.receivedAt, offsetOf(env));
  let parsed = parseWithRules(msg, today);
  if (image || needsAi(parsed, msg)) {
    const ai = await parseWithAi(env.ANTHROPIC_API_KEY, env.AI_MODEL ?? "claude-opus-5-5", msg, today, image);
    parsed = merge(parsed, ai);
  }
  // Messages that aren't about an order are dropped without being stored.
  if (!parsed.relevant) return { outcome: "ignored", parsed };

  // A likely scam never becomes an order; it is kept only so you can be warned about it.
  if (parsed.warning) {
    await store.addEvent(msg, parsed, null, "scam warning");
    return { outcome: "warning", parsed };
  }

  const now = msg.receivedAt;
  const decision = decide(parsed, await store.candidates(now), now);

  let order: Order;
  let statusChanged = false;
  if (decision.action === "update") {
    const current = (await store.get(decision.orderId))!;
    const patch = patchFor(current, parsed, now);
    if (decision.guess) patch.needs_review = 1;
    order = await store.update(current.id, patch, now);
    statusChanged = patch.status !== undefined;
  } else {
    const base = decision.copyFrom ? (await store.get(decision.copyFrom)) ?? undefined : undefined;
    const fresh = newOrderFrom(parsed, now, base);
    if (decision.guess) fresh.needs_review = 1;
    order = await store.create(fresh);
    statusChanged = true;
  }
  await store.addEvent(msg, parsed, order.id, decision.reason);

  return {
    outcome: decision.action === "update" ? "updated" : "created",
    order,
    parsed,
    reason: decision.reason,
    guess: decision.guess,
    statusChanged,
  };
}
