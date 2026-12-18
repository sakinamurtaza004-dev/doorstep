import { dayView } from "./digest";
import { addDays, localDate } from "./time";
import { dueOf, escapeHtml as h, paymentLabel, rupees, sourceOf, STATUS_LABEL, titleOf } from "./format";
import type { Order } from "./types";

/** Every colour, size and space the page uses lives here and nowhere else. */
const THEME = `
:root {
  --bg: #f6f5f2; --surface: #ffffff; --text: #1d1d1b; --muted: #6b6a66; --line: #e4e2dc;
  --accent: #1f5eff; --accent-text: #ffffff; --cash: #a34a00; --cash-bg: #fff1e3;
  --accent-hover: #1647c4; --warn: #b3261e; --warn-bg: #fdecea; --otp-bg: #eef3ff;
  --space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px; --space-6: 24px; --space-8: 32px;
  --radius: 12px; --radius-small: 8px;
  --font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --size-small: 0.875rem; --size-body: 1rem; --size-title: 1.125rem; --size-h1: 1.5rem; --size-otp: 1.5rem;
  --weight-strong: 600; --focus-width: 2px; --focus-offset: 2px;
  --tap: 44px;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121211; --surface: #1d1d1b; --text: #f1f0ec; --muted: #a3a19b; --line: #2f2e2b;
    --accent: #7aa2ff; --accent-text: #0b0b0a; --cash: #ffb36b; --cash-bg: #3a2614;
    --accent-hover: #a5c0ff; --warn: #ff8a80; --warn-bg: #3b1715; --otp-bg: #1b2440;
  }
}`;

const STYLE = `
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: var(--size-body)/1.45 var(--font); }
main { max-width: 640px; margin: 0 auto; padding: var(--space-4) var(--space-4) var(--space-8); }
header { margin-bottom: var(--space-6); }
h1 { font-size: var(--size-h1); margin: 0; }
h2 { font-size: var(--size-body); color: var(--muted); margin: var(--space-8) 0 var(--space-3); }
h3 { font-size: var(--size-title); margin: 0; }
p { margin: 0; }
.date, .meta { color: var(--muted); font-size: var(--size-small); }
.summary { margin-top: var(--space-3); font-size: var(--size-title); }
.cash { color: var(--cash); background: var(--cash-bg); border-radius: var(--radius-small); padding: 0 var(--space-2); font-weight: var(--weight-strong); }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-3); }
article { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: var(--space-4); display: grid; gap: var(--space-2); }
.row { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
.tag { font-size: var(--size-small); border: 1px solid var(--line); border-radius: 999px; padding: 0 var(--space-2); }
.tag.failed { color: var(--warn); border-color: var(--warn); }
.tag.due { color: var(--cash); border-color: var(--cash); }
.otp { background: var(--otp-bg); border-radius: var(--radius-small); padding: var(--space-2) var(--space-3); display: flex; justify-content: space-between; align-items: center; }
.otp strong { font-size: var(--size-otp); letter-spacing: 0.15em; font-variant-numeric: tabular-nums; }
.review { border-color: var(--warn); background: var(--warn-bg); }
.actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-1); }
.actions form { margin: 0; }
button, .button { min-height: var(--tap); padding: 0 var(--space-4); border-radius: var(--radius-small); border: 1px solid var(--line);
  background: var(--surface); color: var(--text); font: inherit; font-size: var(--size-small); cursor: pointer; display: inline-flex; align-items: center; text-decoration: none; }
button.primary { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
button:hover, .button:hover { border-color: var(--accent); }
button.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
button:focus-visible, .button:focus-visible, a:focus-visible { outline: var(--focus-width) solid var(--accent); outline-offset: var(--focus-offset); }
a { color: var(--accent); }
.compact article { padding: var(--space-3) var(--space-4); }
.empty { color: var(--muted); }
footer { margin-top: var(--space-8); color: var(--muted); font-size: var(--size-small); }
`;

function actionButton(o: Order, action: string, label: string, primary = false): string {
  return `<form method="post" action="/orders/${o.id}/${action}"><button type="submit" aria-describedby="order-${o.id}"${primary ? ' class="primary"' : ""}>${label}</button></form>`;
}

/** Only plain web links become buttons; anything else (javascript:, data:) from a forwarded text is dropped. */
function safeLink(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function dueLabel(eta: string, today: string): string {
  if (eta < today) return "Was due " + eta.slice(8, 10) + "/" + eta.slice(5, 7);
  if (eta === today) return "Due today";
  if (eta === addDays(today, 1)) return "Due tomorrow";
  return "Due " + eta.slice(8, 10) + "/" + eta.slice(5, 7);
}

function card(o: Order, full: boolean, today: string): string {
  const due = dueOf(o);
  const tags = [
    `<span class="tag${o.status === "failed" ? " failed" : ""}">${STATUS_LABEL[o.status]}</span>`,
    full || o.payment !== "unknown" ? `<span class="tag${due ? " due" : ""}">${h(paymentLabel(o))}</span>` : "",
    o.eta && full ? `<span class="tag">${h(dueLabel(o.eta, today))}</span>` : "",
    o.owner ? `<span class="tag">For ${h(o.owner)}</span>` : "",
  ].join("");
  const src = sourceOf(o);
  const meta = [src, o.awb].filter(Boolean).join(" · ");
  const track = safeLink(o.tracking_url);
  const showOtp = o.otp && (o.status === "out_for_delivery" || o.status === "failed" || o.status === "in_transit");
  const actions = full
    ? [
        due ? actionButton(o, "paid", "Mark paid") : "",
        o.status !== "delivered" ? actionButton(o, "delivered", "Mark delivered") : "",
        track ? `<a class="button" href="${h(track)}" rel="noopener noreferrer" aria-describedby="order-${o.id}">Track</a>` : "",
      ].join("")
    : "";
  return `<li><article${o.needs_review ? ' class="review"' : ""}>
  <h3 id="order-${o.id}">${h(titleOf(o))}</h3>
  ${meta ? `<p class="meta">${h(meta)}</p>` : ""}
  <div class="row">${tags}</div>
  ${showOtp ? `<p class="otp"><span>Delivery OTP</span><strong>${h(o.otp!)}</strong></p>` : ""}
  ${o.needs_review ? `<p>Matched by a guess. Is this the same parcel?</p><div class="actions">${actionButton(o, "confirm", "Yes, same parcel", true)}${actionButton(o, "split", "No, separate")}</div>` : ""}
  ${actions ? `<div class="actions">${actions}</div>` : ""}
</article></li>`;
}

function section(title: string, orders: Order[], full: boolean, today: string, empty?: string): string {
  if (!orders.length && !empty) return "";
  const body = orders.length ? `<ul>${orders.map((o) => card(o, full, today)).join("")}</ul>` : `<p class="empty">${empty}</p>`;
  return `<section${full ? "" : ' class="compact"'}><h2>${title}</h2>${body}</section>`;
}

export function renderPage(active: Order[], done: Order[], nowIso: string, offset: number): string {
  const v = dayView(active, nowIso, offset);
  const date = new Date(new Date(nowIso).getTime() + offset * 60_000).toLocaleDateString("en-IN", {
    weekday: "long", day: "numeric", month: "long", timeZone: "UTC",
  });
  // Link to the first guessed match in the order the page shows them.
  const firstCheck = [...v.today, ...v.upcoming].find((o) => o.needs_review);
  const checks = v.review.length && firstCheck ? ` · <a href="#order-${firstCheck.id}">${v.review.length} to check</a>` : "";
  const summary = (v.today.length
    ? `${v.today.length} ${v.today.length === 1 ? "delivery" : "deliveries"} today · ${v.cashDue ? `keep <span class="cash">${rupees(v.cashDue)}</span> ready` : "nothing to pay"}`
    : active.length
      ? `Nothing expected today · ${active.length} on the way`
      : "Nothing on the way") + checks;
  const today = localDate(nowIso, offset);

  return `<!doctype html>
<html lang="en-IN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Today at your door</title>
<style>${THEME}${STYLE}</style>
</head>
<body>
<main>
  <header>
    <h1>Today at your door</h1>
    <p class="date"><time datetime="${today}">${h(date)}</time></p>
    <p class="summary">${summary}</p>
  </header>
  ${section("Today", v.today, true, today, "No deliveries expected today.")}
  ${section("On the way", v.upcoming, true, today)}
  ${section("Recently delivered", done, false, today)}
  <footer>Orders are added from your forwarded texts, order emails and the WhatsApp bot.</footer>
</main>
</body>
</html>`;
}
