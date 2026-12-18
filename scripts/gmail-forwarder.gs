/**
 * Doorstep: Gmail forwarder (Google Apps Script).
 *
 * Runs inside your own Google account, so it needs no Google app review.
 * Every 15 minutes it finds new order and shipping emails and sends them to your Doorstep service.
 *
 * Setup (once):
 *   1. Go to https://script.google.com → New project, paste this file in.
 *   2. Project Settings → Script properties → add:
 *        DOORSTEP_URL    https://doorstep.<your-subdomain>.workers.dev/ingest
 *        DOORSTEP_TOKEN  <the ACCESS_TOKEN you set on the worker>
 *   3. Run `setup` once and allow access when Google asks.
 */

const SEARCH =
  '(order OR shipped OR dispatched OR delivered OR "out for delivery" OR AWB OR tracking OR "cash on delivery") ' +
  '-category:promotions -category:social';

function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('forwardNewEmails').timeBased().everyMinutes(15).create();
  // Start from the last 3 days so you see something straight away.
  PropertiesService.getScriptProperties().setProperty('LAST_RUN', String(Math.floor(Date.now() / 1000) - 3 * 86400));
  forwardNewEmails();
}

function forwardNewEmails() {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('DOORSTEP_URL');
  const token = props.getProperty('DOORSTEP_TOKEN');
  if (!url || !token) throw new Error('Set DOORSTEP_URL and DOORSTEP_TOKEN in Script properties.');

  const since = Number(props.getProperty('LAST_RUN') || Math.floor(Date.now() / 1000) - 86400);
  const startedAt = Math.floor(Date.now() / 1000);
  const threads = GmailApp.search(SEARCH + ' after:' + since, 0, 50);

  const messages = [];
  threads.forEach((thread) => {
    thread.getMessages().forEach((m) => {
      if (m.getDate().getTime() / 1000 < since) return;
      messages.push({
        channel: 'email',
        sender: m.getFrom(),
        title: m.getSubject(),
        // Plain text only, trimmed: enough for order details, nothing more.
        text: m.getPlainBody().replace(/\n{3,}/g, '\n\n').slice(0, 8000),
        receivedAt: m.getDate().toISOString(),
      });
    });
  });

  if (messages.length) {
    const res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ messages: messages }),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) throw new Error('Doorstep answered ' + res.getResponseCode() + ': ' + res.getContentText());
  }
  props.setProperty('LAST_RUN', String(startedAt));
}
