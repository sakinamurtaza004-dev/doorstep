# Doorstep

A personal parcel agent. It reads your order texts, app notifications and order emails, works out which messages belong to the same order, and tells you every morning:

> ☀️ **Today at your door** · Fri 18 Dec
> 2 deliveries · keep **₹3,298** ready
>
> **Puma Running Shoes** · Flipkart · via Ekart · Out for delivery · COD ₹2,499 · OTP `8890`
> **Bewakoof order** · via Delhivery · Out for delivery · COD ₹799 · OTP `4821`

The main thing it does is join a courier text that only has a tracking number ("Delhivery AWB 1490811234567 is out for delivery") to the order it belongs to ("Bewakoof, ₹799, cash on delivery").

<img src="docs/page.png" alt="The Today at your door page on a phone: two parcels out for delivery with their OTPs and ₹3,298 to keep ready, three more on the way, one delivered." width="320">

## What you get

- **WhatsApp bot.** A morning summary at 8:00, an alert when a parcel is out for delivery or a delivery fails, and a warning when a text looks like a fake courier or India Post scam. Forward it any order message, email text, link or screenshot to add an order. Several family numbers can use the same bot.
- **A web page.** "Today at your door": today's parcels with their OTPs and the cash to keep ready, everything on the way, and what was recently delivered. You can mark orders as paid or delivered from it.
- **Automatic input.** Your phone forwards delivery texts and shopping-app notifications, and a small Gmail script forwards order emails.

## How it works

```
Phone: SMS + app notifications ──┐
Gmail script: order emails ──────┼──▶  Doorstep (Cloudflare Worker)  ──▶  WhatsApp bot + morning summary
WhatsApp: forwards, screenshots ─┘      1. drop bank, login and sale texts      ──▶  Web page
                                        2. read the order details (rules, AI if needed)
                                        3. match the message to an order
                                        4. save it (Cloudflare D1 database)
```

- **Reading messages.** Built-in rules know the main Indian couriers (Delhivery, Blue Dart, Xpressbees, Ecom Express, Shadowfax, DTDC, Ekart, India Post, Valmo…) and shops (Amazon, Flipkart, Myntra, Meesho, Ajio, Nykaa…). If an Anthropic API key is set, Claude reads the messages the rules can't, and any screenshots. Without a key, the rules still read most texts.
- **Matching.** Messages join an order by tracking number, then order number, then tracking link, then brand or product. If it can only guess, for example a bare "Ekart parcel out for delivery, collect ₹2,499" with one Flipkart COD order waiting, it links them and asks you on WhatsApp to confirm with ✓ Same parcel / ✗ Separate buttons.
- **Privacy.** Bank alerts, login OTPs and marketing texts are dropped before anything is stored. The message text is wiped 30 days after an order is delivered. Everything is stored in your own Cloudflare account. Messages to and from the bot pass through Meta, because the official WhatsApp Cloud API is run by Meta; bot chats are not end-to-end encrypted the way chats between people are. The bot answers only the numbers you list.

## What it costs

| Part | Cost |
|---|---|
| Cloudflare Workers + D1 | Free tier is plenty for one household |
| WhatsApp bot | Free on Meta's test number. With your own number, replies within 24 hours are free; a template sent outside that window is a "utility" message, roughly ₹0.11–0.15 each in India ([Meta's rate card](https://developers.facebook.com/docs/whatsapp/pricing)). A few rupees a month for one household. |
| SMS / notification forwarding app | Free |
| Gmail script (Google Apps Script) | Free |
| AI reading (optional) | Pay-per-use Anthropic API; only for messages the rules can't read, and screenshots |

`AI_MODEL` in `wrangler.toml` picks the model. It defaults to `claude-opus-5-5`; `claude-haiku-5-5` costs far less if you'd rather trade some accuracy for price.

## Setup (about 30 minutes)

You need a computer with [Node.js](https://nodejs.org) 20+ for the first deploy. After that, everything runs in the cloud.

### 1. Deploy the service

```bash
git clone <this repo> && cd doorstep
npm install
npx wrangler login                 # opens Cloudflare in the browser (free account)
npx wrangler d1 create doorstep    # copy the database_id it prints into wrangler.toml
npm run db:remote                  # creates the tables
```

Choose a long random password for the service. It protects your data:

```bash
npx wrangler secret put ACCESS_TOKEN
```

```bash
npm run deploy                     # prints your address, e.g. https://doorstep.<you>.workers.dev
```

Put that address in `PUBLIC_URL` in `wrangler.toml` and run `npm run deploy` again, so the morning message can link to your page.

### 2. WhatsApp bot

Doorstep uses Meta's official **WhatsApp Cloud API**, not an unofficial WhatsApp Web hack, so your own WhatsApp account is never at risk of a ban.

The bot needs its own phone number. Meta gives you a free **test number**, which can message up to 5 numbers that you verify, enough for a household. You can move to a real number later. A number used by the bot can't also be used in the normal WhatsApp app.

Meta changes its dashboard often, so the button names below may differ slightly.

1. Go to [developers.facebook.com](https://developers.facebook.com), log in with Facebook, and create an app. Pick the WhatsApp use case ("Connect with customers through WhatsApp"). Meta creates a test WhatsApp business account and a test number for you.
2. In the app, open **WhatsApp → API Setup**:
   - Copy the **Phone number ID**. It's a long number, not the phone number itself.
   - Under **To**, add your own WhatsApp number and those of anyone else who'll use it, and enter the code WhatsApp sends each one.
3. Get a token that doesn't expire. The token on the API Setup page lasts only 24 hours, which is fine for a first try.
   In [Meta Business Settings](https://business.facebook.com/settings):
   1. Go to **Users → System users → Add** and create an admin system user.
   2. Use **Assign assets** to give it your app and your WhatsApp account.
   3. Choose **Generate token**, tick `whatsapp_business_messaging` and `whatsapp_business_management`, and set expiry to **Never**.
4. In the app, open **App settings → Basic** and copy the **App secret**.
5. Save all of it:
   ```bash
   npx wrangler secret put WHATSAPP_TOKEN             # the system user token
   npx wrangler secret put WHATSAPP_PHONE_NUMBER_ID
   npx wrangler secret put WHATSAPP_APP_SECRET
   npx wrangler secret put WHATSAPP_VERIFY_TOKEN      # any random string you make up
   npx wrangler secret put WHATSAPP_ALLOWED_NUMBERS   # e.g. 919876543210,919812345678
   ```
   Write numbers with the country code and no `+` or spaces. Every number on the list can use the bot and gets the alerts. Messages from any other number are ignored.
6. In the app, open **WhatsApp → Configuration → Webhook → Edit**:
   - **Callback URL:** `https://doorstep.<you>.workers.dev/whatsapp`
   - **Verify token:** the same random string as `WHATSAPP_VERIFY_TOKEN`
   - Choose **Verify and save**, then under **Webhook fields** subscribe to `messages`.
7. Save the bot's number in your contacts as "Doorstep" and send it `hi`. It replies with the list of commands.

#### The 24-hour rule

WhatsApp lets a bot send normal messages only within 24 hours of your last message to it. Outside that window it may only send a template that Meta has approved. Doorstep handles this for you:

- **Window open** (you've written to the bot in the last day): alerts and the morning message arrive in full.
- **Window closed, with a template:** you get a one-line template like *"Doorstep update: Out for delivery: Bewakoof order, COD ₹799, OTP 4821."* Tap **Show details**, or send anything, and the full messages follow.
- **Window closed, no template:** updates wait, and you get them the next time you message the bot. Replying anything to the morning message keeps the window open for another day.

To set up the template, open **WhatsApp Manager → Message templates → Create template**:

| Field | Value |
|---|---|
| Category | Utility |
| Name | `doorstep_update` |
| Language | English (if you pick English (US), set `WHATSAPP_TEMPLATE_LANG = "en_US"`) |
| Body | `Doorstep update: {{1}}. Tap Show details for the full message.` |
| Sample for {{1}} | `Out for delivery: Puma Running Shoes, COD ₹2,499, OTP 7712` |
| Button | Quick reply: `Show details` |

Once Meta approves it, which usually takes minutes to a day, set `WHATSAPP_TEMPLATE = "doorstep_update"` in `wrangler.toml` and run `npm run deploy`.

### 3. Optional: AI reading

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

Get a key from the [Claude Console](https://platform.claude.com). Without it, screenshots can't be read and unusual messages may be missed.

### 4. Phone: forward delivery texts (Android)

Use any app that can send incoming SMS to a web address. For example, **SMS to URL Forwarder** (open source, on F-Droid and Google Play) or **MacroDroid** (*SMS received* trigger → *HTTP request* action).

- **URL:** `https://doorstep.<you>.workers.dev/ingest?token=YOUR_ACCESS_TOKEN`
- **Method:** POST, JSON body. Use whatever placeholders your app offers for sender, text and time, e.g.:
  ```json
  {"channel": "sms", "sender": "%from%", "text": "%text%", "receivedAt": "%sentStamp%"}
  ```
- **Filter (recommended):** forward only texts containing words like `order`, `AWB`, `deliver`, `shipment`, `COD`, `OTP`, `parcel`, `courier`. The service drops bank and login texts anyway, but they're better never sent.

**App notifications** (Amazon, Flipkart, Myntra and others that notify instead of texting): in MacroDroid, use the *Notification received* trigger for those apps, with an HTTP request sending
`{"channel": "notification", "sender": "<app name>", "title": "<notification title>", "text": "<notification text>"}`.

Android notes:
- If Android hides the SMS or notification permission for an app installed outside the Play Store, open the app's **App info → ⋮ → Allow restricted settings** first.
- On Xiaomi, Vivo, Oppo and Realme phones, turn on **Autostart** and set battery to **No restrictions** for the forwarding app, or it will stop in the background.

iPhone: Shortcuts → Automation → *Message* → *Message contains* "AWB" (add one automation per word) → *Get contents of URL* with the same URL and JSON.

### 5. Gmail: forward order emails

Follow the steps at the top of [`scripts/gmail-forwarder.gs`](scripts/gmail-forwarder.gs). It runs in your own Google account every 15 minutes and sends only emails that look like orders or shipping updates.

### 6. Open your page

Open `https://doorstep.<you>.workers.dev/?key=YOUR_ACCESS_TOKEN` once on your phone and add it to your home screen. A cookie keeps you signed in after that.

## Using it

Type these to the bot on WhatsApp. A slash is optional (`today` and `/today` both work). Anything longer than a short command is read as a forwarded message.

| Send | What it does |
|---|---|
| Forward any message or screenshot | Adds it to the right order |
| `today` | Today's deliveries, cash to keep ready, OTPs |
| `list` | Everything on the way |
| `paid 12` | COD order #12 is paid |
| `got 12` | #12 arrived |
| `for 12 Mom` | Who #12 is for |
| `merge 12 15` | #15 is really the same parcel as #12 |
| `drop 12` | Delete #12 |
| `fix` | Orders matched by a guess, with ✓ / ✗ buttons |
| `page` | Link to the web page |
| `help` | This list |

Alerts arrive on their own when a parcel is **out for delivery**, a **delivery fails**, a text looks like a **scam**, or a courier text was **matched by a guess**. New orders and deliveries aren't announced, so WhatsApp doesn't buzz for every email; they're in the morning message and on the page.

## Development

```bash
cp .dev.vars.example .dev.vars     # set ACCESS_TOKEN at least
npm run db:local
npm run dev                        # http://127.0.0.1:8787
npm test                           # parser, matching and WhatsApp tests
npm run typecheck
```

Send a test message:

```bash
curl -X POST "http://127.0.0.1:8787/ingest?token=YOUR_ACCESS_TOKEN" -H 'content-type: application/json' \
  -d '{"channel":"sms","sender":"JD-DLHVRY","text":"Your Delhivery shipment with AWB 1490811234567 from Bewakoof is out for delivery today. Keep Rs.799 ready (COD). OTP 4821."}'
```

### Code map

| File | What it does |
|---|---|
| `src/parsers/rules.ts` | Filters out bank, login and sale texts; reads couriers, shops, AWB, order IDs, COD, OTP, dates; flags scam texts |
| `src/parsers/ai.ts` | Claude reads what the rules can't (and screenshots); returns structured JSON |
| `src/match.ts` | Decides which order a message belongs to, and what to update |
| `src/pipeline.ts` | Read → match → save, for one message |
| `src/store.ts` | Database access, de-duplication, 30-day cleanup |
| `src/whatsapp.ts` | WhatsApp bot: webhook check, commands, forwards, alerts, ✓/✗ buttons, the 24-hour window and outbox |
| `src/digest.ts` | The morning summary |
| `src/page.ts` | The "Today at your door" web page |
| `scripts/gmail-forwarder.gs` | Gmail → Doorstep |

## Known limits

- The rules were written from typical Indian courier and shop texts, not from a large real sample. Expect some messages to be read wrong at first. Forward a misread message to the bot, check the result, and add a test in `test/` when you fix a rule.
- Courier status comes only from the messages you receive. The service doesn't check courier websites itself.
- Orders placed through Instagram DMs can only be added by forwarding the chat or a screenshot to the bot.
- One person per deployment. Household members share the page link and the WhatsApp bot (add their numbers to `WHATSAPP_ALLOWED_NUMBERS`), but there are no separate accounts.
