const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Local calendar date (YYYY-MM-DD) for a timestamp, given the offset from UTC in minutes (India: 330). */
export function localDate(iso: string, offsetMinutes: number): string {
  const t = new Date(iso).getTime() + offsetMinutes * 60_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Reads a delivery date out of phrases like "by 21st Dec", "on 21 December", "21/12",
 * "today", "tomorrow". `today` is the local date the message arrived.
 */
export function parseEta(text: string, today: string): string | undefined {
  const t = text.toLowerCase();
  const ctx = /(deliver|arriv|expect|reach|by |on |eta|estimated)/;

  if (/\b(today|tonight)\b/.test(t) && /(deliver|out for delivery|arriv|expect)/.test(t)) return today;
  if (/\btomorrow\b/.test(t) && ctx.test(t)) return addDays(today, 1);

  const year = Number(today.slice(0, 4));
  const todayMonth = Number(today.slice(5, 7));
  const build = (day: number, month: number): string | undefined => {
    if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12)) return undefined;
    // A December message talking about "5 Jan" means next year.
    const y = month < todayMonth - 6 ? year + 1 : year;
    return `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  };

  // "by 21st Dec", "on 21 December", "expected 21-Dec"
  const m1 = t.match(
    /(?:by|on|before|expected|delivery|arriv\w*|eta)[^0-9a-z]{0,12}(?:\w+day,?\s*)?(\d{1,2})(?:st|nd|rd|th)?[\s\-/]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/,
  );
  if (m1) return build(Number(m1[1]), MONTHS.indexOf(m1[2]) + 1);

  // "by Dec 21"
  const m2 = t.match(
    /(?:by|on|before|expected|delivery|arriv\w*|eta)[^0-9a-z]{0,12}(?:\w+day,?\s*)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})\b/,
  );
  if (m2) return build(Number(m2[2]), MONTHS.indexOf(m2[1]) + 1);

  // "by 21/12" or "by 21-12-2026"
  const m3 = t.match(/(?:by|on|before|expected|delivery)[^0-9]{0,12}(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?\b/);
  if (m3) return build(Number(m3[1]), Number(m3[2]));

  return undefined;
}
