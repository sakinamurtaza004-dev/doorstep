import { chatLine, dueOf, plain, rupees, STATUS_LABEL, titleOf } from "./format";
import { localDate } from "./time";
import type { Order } from "./types";

export interface DayView {
  today: Order[];
  upcoming: Order[];
  cashDue: number;
  review: Order[];
}

/** Splits open orders into "at your door today" and "on the way". */
export function dayView(active: Order[], nowIso: string, offsetMinutes: number): DayView {
  const today = localDate(nowIso, offsetMinutes);
  const isToday = (o: Order) =>
    o.status === "out_for_delivery" ||
    (o.eta !== null && o.eta <= today && o.status !== "ordered") ||
    (o.status === "failed" && localDate(o.updated_at, offsetMinutes) >= today);
  const t = active.filter((o) => !o.hidden && isToday(o));
  const up = active.filter((o) => !o.hidden && !isToday(o));
  return {
    today: t,
    upcoming: up,
    cashDue: t.reduce((sum, o) => sum + (dueOf(o) ?? 0), 0),
    review: active.filter((o) => o.needs_review),
  };
}

const DAY_FMT = (iso: string, offset: number) =>
  new Date(new Date(iso).getTime() + offset * 60_000).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** The morning message. Returns "" when there is nothing worth saying (unless `always`). */
export function buildDigest(active: Order[], nowIso: string, offset: number, pageUrl: string, opts: { always?: boolean } = {}): string {
  const v = dayView(active, nowIso, offset);
  if (!opts.always && v.today.length === 0 && v.review.length === 0) return "";

  const lines: string[] = [`☀️ *Today at your door* · ${DAY_FMT(nowIso, offset)}`];
  if (v.today.length === 0) {
    lines.push("Nothing expected today.");
  } else {
    const cash = v.cashDue ? ` · keep *${rupees(v.cashDue)}* ready` : " · nothing to pay";
    lines.push(`${v.today.length} ${v.today.length === 1 ? "delivery" : "deliveries"}${cash}`, "");
    lines.push(...v.today.map((o) => chatLine(o)).join("\n\n").split("\n"));
  }
  if (v.upcoming.length) {
    lines.push("", `*On the way (${v.upcoming.length})*`);
    for (const o of v.upcoming.slice(0, 8)) {
      const when = o.eta ? ` · ${o.eta.slice(8, 10)}/${o.eta.slice(5, 7)}` : "";
      lines.push(`#${o.id} ${plain(titleOf(o))} · ${STATUS_LABEL[o.status]}${when}${dueOf(o) ? ` · COD ${rupees(dueOf(o))}` : ""}`);
    }
    if (v.upcoming.length > 8) lines.push(`…and ${v.upcoming.length - 8} more`);
  }
  if (v.review.length) lines.push("", `🤔 ${v.review.length} matched by a guess. Reply *fix* to check.`);
  if (pageUrl) lines.push("", pageUrl);
  return lines.join("\n");
}

/** The morning message squeezed into one short line, for when WhatsApp only lets us send a template. */
export function digestShort(active: Order[], nowIso: string, offset: number): string {
  const v = dayView(active, nowIso, offset);
  const parts: string[] = [];
  if (v.today.length) {
    parts.push(`${v.today.length} ${v.today.length === 1 ? "delivery" : "deliveries"} today`);
    parts.push(v.cashDue ? `keep ${rupees(v.cashDue)} ready` : "nothing to pay");
  } else parts.push("nothing expected today");
  if (v.review.length) parts.push(`${v.review.length} to check`);
  return parts.join(", ");
}
