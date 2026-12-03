// Texts inside a company: the log, a test send, and "text this person" from a job. Sending goes through ../sms.ts.
import { Hono } from 'hono';
import type { Env } from '../env';
import { need } from './tenant';
import { sendSms, smsConfigured, smsProvider, smsFrom, e164, handleInbound } from '../sms';
import { logEvent } from './timeline';

type Ctx = { Bindings: Env; Variables: any };
export const smsRoutes = new Hono<Ctx>();
const fail = (m: string, status = 400) => Object.assign(new Error(m), { status });

/** Recent texts for this company, newest first, and whether a provider is connected. */
smsRoutes.get('/', async c => {
  const t = need(c, 'sms');
  const rows = (await c.env.DB.prepare('SELECT id, direction, phone, body, status, error, context, actor, created_at FROM sms_messages WHERE company_id=? ORDER BY created_at DESC LIMIT 100').bind(t.company.id).all<any>()).results;
  const phones = [...new Set(rows.map(r => r.phone))];
  const people = phones.length ? (await t.db.prepare('SELECT id, name, phone FROM people').all<any>()).results : [];
  const who = (p: string) => people.find(x => e164(x.phone) === p)?.name ?? '';
  return c.json({
    configured: smsConfigured(c.env),
    provider: smsProvider(c.env),
    from: smsFrom(c.env),
    messages: rows.map(r => ({ ...r, context: JSON.parse(r.context || '{}'), who: who(r.phone) })),
  });
});

/** Text a person (by id) or a number, optionally about a job. Logged on the job's timeline. */
smsRoutes.post('/send', async c => {
  const t = need(c, 'sms');
  if (t.viewing) throw fail('Previewing another role: switch back to send texts.', 403);
  const b = await c.req.json<{ person_id?: string; phone?: string; body?: string; job_id?: string }>();
  const body = String(b.body ?? '').trim(); if (!body) throw fail('Write the message.');
  let phone = b.phone ?? '', name = '';
  if (b.person_id) { const p = await t.db.prepare('SELECT name, phone FROM people WHERE id=?').bind(b.person_id).first<any>(); if (!p) throw fail('Person not found', 404); phone = p.phone; name = p.name; }
  if (!e164(phone)) throw fail(name ? `${name} has no mobile number on file.` : 'Enter a mobile number.');
  const job = b.job_id ? await t.db.prepare('SELECT id, number FROM jobs WHERE id=?').bind(b.job_id).first<any>() : null;
  const r = await sendSms(c.env, { companyId: t.company.id, to: phone, body, actor: t.actor, context: { kind: 'note', job_id: job?.id, person_id: b.person_id } });
  if (job) await logEvent(t.db, { kind: 'sms', actor: t.actor, title: `Text to ${name || e164(phone)}${r.status === 'logged' ? ' (logged, texting not connected)' : ''}`, body, links: [['job', job.id], ['person', b.person_id ?? null]] as any });
  return c.json(r);
});

/** Owner: send yourself a test text. */
smsRoutes.post('/test', async c => {
  const t = need(c, 'admin');
  const b = await c.req.json<{ phone?: string }>();
  if (!e164(b.phone ?? '')) throw fail('Enter your mobile number.');
  return c.json(await sendSms(c.env, { companyId: t.company.id, to: b.phone!, body: `Service Road: texting works for ${t.company.name}. Reply STOP to stop texts.`, actor: t.actor, context: { kind: 'test' } }));
});

/** Owner, texting not connected: simulate a reply, to test reply handling before a provider is connected. */
smsRoutes.post('/simulate-reply', async c => {
  const t = need(c, 'admin');
  if (smsConfigured(c.env)) throw fail('Texting is connected: reply from a real phone instead.', 400);
  const b = await c.req.json<{ phone?: string; body?: string }>();
  return c.json({ reply: await handleInbound(c.env, b.phone ?? '', b.body ?? '') });
});
