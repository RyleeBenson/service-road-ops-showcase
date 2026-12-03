// Text messages, through either of two providers (no Twilio):
//  - Azure Communication Services SMS: a Canadian toll-free number on an ACS resource in a pay-as-you-go subscription
//    (the Sponsored subscription can't hold numbers). Replies arrive through Event Grid at /api/sms/azure?key=…
//  - An Android phone running SMS Gateway for Android (sms-gate.app): texts go out from that phone's own local number.
//    Replies arrive signed at /api/sms/android.
// One sending number serves every company; each message is logged in the control plane with its company and record,
// so a reply lands on the right job and reaches dispatch. With neither provider set, texts are logged, not sent, so
// everything can be tried first. STOP / START / HELP are honoured here.
import { Hono } from 'hono';
import type { Env } from './env';
import { pushToUser } from './push';
import { acsFetch } from './email';

export type SmsContext = { kind?: string; job_id?: string; booking_id?: string; person_id?: string; [k: string]: unknown };
const nowIso = () => new Date().toISOString();
const nid = () => `sms-${crypto.randomUUID()}`;

/** North American numbers to E.164. Returns '' if it can't be a textable number. */
export function e164(raw: string): string {
  const d = String(raw ?? '').replace(/[^\d+]/g, '');
  if (/^\+\d{10,15}$/.test(d)) return d;
  const n = d.replace(/\D/g, '');
  if (n.length === 10) return `+1${n}`;
  if (n.length === 11 && n.startsWith('1')) return `+${n}`;
  return '';
}
export type SmsProvider = 'azure' | 'android' | null;
export const smsProvider = (env: Env): SmsProvider => env.ACS_SMS_FROM ? 'azure' : env.SMSGATE_USER && env.SMSGATE_PASS ? 'android' : null;
export const smsConfigured = (env: Env) => smsProvider(env) !== null;
export const smsFrom = (env: Env) => smsProvider(env) === 'azure' ? env.ACS_SMS_FROM! : smsProvider(env) === 'android' ? 'Android phone gateway' : '';
const gateUrl = (env: Env) => (env.SMSGATE_URL || 'https://api.sms-gate.app/3rdparty/v1').replace(/\/$/, '');

/** Send one text. Never throws for provider errors: the result and the log say what happened. */
export async function sendSms(env: Env, m: { companyId: string; to: string; body: string; context?: SmsContext; actor?: string; optOutConfirmation?: boolean }) {
  const phone = e164(m.to);
  const body = String(m.body ?? '').slice(0, 1200);
  const id = nid(); const now = nowIso();
  const log = (status: string, sid = '', error = '') => env.DB.prepare('INSERT INTO sms_messages (id,company_id,direction,phone,body,status,provider_sid,error,context,actor,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, m.companyId, 'out', phone || String(m.to ?? ''), body, status, sid, error, JSON.stringify(m.context ?? {}), m.actor ?? '', now, now).run();
  if (!phone) { await log('failed', '', 'Not a textable phone number.'); return { id, status: 'failed', error: 'Not a textable phone number.' }; }
  if (!m.optOutConfirmation && await env.DB.prepare('SELECT 1 FROM sms_optouts WHERE phone=?').bind(phone).first()) { await log('blocked', '', 'This number replied STOP.'); return { id, status: 'blocked', error: 'This number replied STOP.' }; }
  const provider = smsProvider(env);
  if (!provider) { await log('logged'); return { id, status: 'logged' }; }
  try {
    if (provider === 'azure') {
      const r = await acsFetch(env.ACS_SMS_ENDPOINT || env.ACS_ENDPOINT, env.ACS_SMS_KEY || env.ACS_KEY, '/sms?api-version=2021-03-07',
        JSON.stringify({ from: env.ACS_SMS_FROM, smsRecipients: [{ to: phone }], message: body, smsSendOptions: { enableDeliveryReport: true, tag: id } }));
      const j: any = await r.json().catch(() => ({}));
      const v = j.value?.[0];
      if (r.status !== 202 || !v?.successful) { const e = String(v?.errorMessage ?? j.error?.message ?? `Azure returned ${r.status}`).slice(0, 300); await log('failed', v?.messageId ?? '', e); return { id, status: 'failed', error: e }; }
      await log('sent', String(v.messageId ?? '')); return { id, status: 'sent' };
    }
    const r = await fetch(`${gateUrl(env)}/messages`, {
      method: 'POST', body: JSON.stringify({ textMessage: { text: body }, phoneNumbers: [phone], withDeliveryReport: true }),
      headers: { authorization: 'Basic ' + btoa(`${env.SMSGATE_USER}:${env.SMSGATE_PASS}`), 'content-type': 'application/json' },
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) { const e = String(j.message ?? j.error ?? `The phone gateway returned ${r.status}`).slice(0, 300); await log('failed', '', e); return { id, status: 'failed', error: e }; }
    await log('queued', String(j.id ?? '')); return { id, status: 'queued' };
  } catch (e: any) { await log('failed', '', String(e?.message ?? e).slice(0, 300)); return { id, status: 'failed', error: 'Couldn’t reach the text provider.' }; }
}

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const same = (a: string, b: string) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };

export type ReplyHandler = (env: Env, reply: { companyId: string; phone: string; body: string; context: SmsContext; messageId: string }) => Promise<string | void>;
const handlers: Record<string, ReplyHandler> = {};
/** A feature that sends texts (gear confirmations, crew sheets…) registers what to do with replies to its kind. */
export function onSmsReply(kind: string, h: ReplyHandler) { handlers[kind] = h; }

/** Public webhooks. Azure (Event Grid) proves itself with the shared key in the URL; the phone gateway signs each request. */
export const smsHooks = new Hono<{ Bindings: Env }>();
smsHooks.post('/azure', async c => {
  if (!c.env.SMS_WEBHOOK_KEY || !same(c.req.query('key') ?? '', c.env.SMS_WEBHOOK_KEY)) return c.text('Forbidden', 403);
  const events: any[] = [].concat(await c.req.json().catch(() => []));
  for (const ev of events) {
    const type = ev.eventType ?? ev.type; const d = ev.data ?? {};
    // Event Grid's one-time handshake when the subscription is created.
    if (type === 'Microsoft.EventGrid.SubscriptionValidationEvent') return c.json({ validationResponse: d.validationCode });
    if (type === 'Microsoft.Communication.SMSReceived') await replyTo(c.env, d.from, d.message, d.messageId);
    if (type === 'Microsoft.Communication.SMSDeliveryReportReceived' && d.messageId)
      await c.env.DB.prepare('UPDATE sms_messages SET status=?, error=?, updated_at=? WHERE provider_sid=?')
        .bind(String(d.deliveryStatus).toLowerCase() === 'delivered' ? 'delivered' : 'undelivered', d.deliveryStatusDetails ?? '', nowIso(), d.messageId).run();
  }
  return c.body(null, 200);
});
smsHooks.post('/android', async c => {
  const raw = await c.req.text(); const ts = c.req.header('x-timestamp') ?? ''; const sig = (c.req.header('x-signature') ?? '').toLowerCase();
  if (!c.env.SMSGATE_SIGNING_KEY || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return c.text('Forbidden', 403);
  const key = await crypto.subtle.importKey('raw', enc.encode(c.env.SMSGATE_SIGNING_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  if (!same(hex(await crypto.subtle.sign('HMAC', key, enc.encode(raw + ts))), sig)) return c.text('Forbidden', 403);
  const ev: any = JSON.parse(raw || '{}');
  if (ev.event === 'sms:received' && ev.payload) await replyTo(c.env, ev.payload.sender, ev.payload.message, ev.payload.messageId ?? ev.id);
  if ((ev.event === 'sms:delivered' || ev.event === 'sms:failed') && ev.payload?.messageId)
    await c.env.DB.prepare('UPDATE sms_messages SET status=?, updated_at=? WHERE provider_sid=?').bind(ev.event === 'sms:delivered' ? 'delivered' : 'failed', nowIso(), ev.payload.messageId).run();
  return c.body(null, 200);
});
/** Handle a reply and, if there's an answer, text it back from the same number. */
async function replyTo(env: Env, from: string, text: string, sid: string) {
  const answer = await handleInbound(env, from ?? '', text ?? '', sid ?? '');
  if (!answer) return;
  const last = await env.DB.prepare(`SELECT company_id FROM sms_messages WHERE phone=? AND direction='in' ORDER BY created_at DESC LIMIT 1`).bind(e164(from)).first<any>();
  await sendSms(env, { companyId: last?.company_id ?? '', to: from, body: answer, actor: 'Auto-reply', context: { kind: 'auto' }, optOutConfirmation: answer.startsWith('You won’t get more texts') });
}

/** A text came in: opt-out words, then find the last text we sent that number (last 14 days) and hand it to its feature. */
export async function handleInbound(env: Env, from: string, text: string, sid = ''): Promise<string> {
  const phone = e164(from); const body = String(text ?? '').trim().slice(0, 1600); const word = body.toUpperCase();
  const last = await env.DB.prepare(`SELECT id, company_id, context FROM sms_messages WHERE phone=? AND direction='out' AND created_at > ? ORDER BY created_at DESC LIMIT 1`)
    .bind(phone, new Date(Date.now() - 14 * 86400_000).toISOString()).first<any>();
  const ctx: SmsContext = last ? JSON.parse(last.context || '{}') : {};
  const id = nid(); const now = nowIso();
  await env.DB.prepare('INSERT INTO sms_messages (id,company_id,direction,phone,body,status,provider_sid,error,context,actor,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, last?.company_id ?? '', 'in', phone, body, 'received', sid, '', JSON.stringify({ ...ctx, reply_to: last?.id ?? null }), '', now, now).run();
  if (['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(word)) {
    await env.DB.prepare('INSERT INTO sms_optouts (phone, at) VALUES (?, ?) ON CONFLICT (phone) DO UPDATE SET at=excluded.at').bind(phone, now).run();
    return 'You won’t get more texts from this number. Reply START to turn them back on.';
  }
  if (['START', 'UNSTOP'].includes(word) || (word === 'YES' && await env.DB.prepare('SELECT 1 FROM sms_optouts WHERE phone=?').bind(phone).first())) {
    await env.DB.prepare('DELETE FROM sms_optouts WHERE phone=?').bind(phone).run(); return '';
  }
  if (word === 'HELP' || word === 'INFO') return 'Service Road: texts from your dispatch office about your work. Reply STOP to stop texts.';
  if (!last) return 'Thanks. This number doesn’t recognise you yet; please contact your dispatch office.';
  const h = ctx.kind ? handlers[ctx.kind] : undefined;
  if (h) { const r = await h(env, { companyId: last.company_id, phone, body, context: ctx, messageId: id }); if (r) return r; }
  await notifyDispatch(env, last.company_id, `Text from ${phone}`, body, ctx.job_id ? `/jobs/${ctx.job_id}` : '/settings/sms');
  return 'Got it. Dispatch has your message.';
}

/** Push to the company's owners and dispatchers. */
export async function notifyDispatch(env: Env, companyId: string, title: string, body: string, url: string) {
  const staff = (await env.DB.prepare(`SELECT user_id FROM memberships WHERE company_id=? AND role IN ('owner','dispatcher')`).bind(companyId).all<any>()).results;
  for (const s of staff) await pushToUser(env, s.user_id, { title, body: body.slice(0, 160), url }).catch(() => 0);
}
