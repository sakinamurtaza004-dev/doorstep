-- One row per order you're expecting. Money is stored in paise (₹1 = 100).
CREATE TABLE orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  brand         TEXT,
  product       TEXT,
  shop          TEXT,             -- where it was bought: amazon, flipkart, myntra, meesho, instagram, website...
  order_ref     TEXT,             -- the shop's order ID
  awb           TEXT,             -- the courier's tracking number
  courier       TEXT,
  tracking_url  TEXT,
  amount        INTEGER,          -- order value, paise
  payment       TEXT NOT NULL DEFAULT 'unknown', -- cod | prepaid | unknown
  cod_amount    INTEGER,          -- amount due at the door, paise
  paid          INTEGER NOT NULL DEFAULT 0,      -- 1 once you mark a COD order as paid
  status        TEXT NOT NULL DEFAULT 'ordered',
  eta           TEXT,             -- YYYY-MM-DD, local date
  otp           TEXT,
  otp_at        TEXT,
  owner         TEXT,             -- who in the household it's for
  hidden        INTEGER NOT NULL DEFAULT 0,      -- hidden from the household view (gifts)
  needs_review  INTEGER NOT NULL DEFAULT 0,      -- matched by a guess; waiting for a yes/no
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE INDEX orders_awb ON orders(awb);
CREATE INDEX orders_ref ON orders(order_ref);
CREATE INDEX orders_status ON orders(status);

-- Every message that was read, linked to the order it belongs to.
-- Raw text is wiped 30 days after the order is delivered.
CREATE TABLE events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  received_at  TEXT NOT NULL,
  channel      TEXT NOT NULL,     -- sms | notification | email | telegram | screenshot
  sender       TEXT,
  text         TEXT,
  parsed       TEXT NOT NULL,     -- JSON of what was read from the message
  match_reason TEXT,
  fingerprint  TEXT UNIQUE        -- stops the same message being counted twice
);

CREATE INDEX events_order ON events(order_id);
