-- WhatsApp lets a bot send free-form messages only within 24 hours of your last message to it.
-- This table remembers when each allowed number last wrote, so Doorstep knows which kind of message it may send.
CREATE TABLE contacts (
  wa_id            TEXT PRIMARY KEY,  -- phone number with country code, digits only (919876543210)
  last_inbound_at  TEXT NOT NULL
);

-- Updates that couldn't be sent because the 24-hour window was closed.
-- They are delivered the next time you message the bot (or tap "Show details"), and dropped after 7 days.
CREATE TABLE outbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  wa_id       TEXT NOT NULL,
  text        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE INDEX outbox_wa ON outbox(wa_id);

-- Meta can deliver the same webhook twice. Message ids seen in the last 7 days, so a command never runs twice.
CREATE TABLE wa_seen (
  id  TEXT PRIMARY KEY,
  at  TEXT NOT NULL
);
