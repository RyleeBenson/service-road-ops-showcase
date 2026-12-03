// Keeps a presentation (demo) company current: every night, every date in its own database moves forward by the
// days since the last run, so the board, crew sheets, tickets, calendar and inbox always look like "today".
// Only companies with settings.presentation = true are touched; a real company's records never move.
import type { Env } from '../env';
import { localToday } from './sample';
import { companyDb } from '../db/companies';

// table → date columns. Each value keeps its own format (YYYY-MM-DD, YYYY-MM-DDTHH:MM local, or full ISO).
const COLUMNS: Record<string, string[]> = {
  jobs: ['req_date', 'created_at', 'updated_at'], bookings: ['start_at', 'end_at', 'created_at'],
  time_off: ['start_date', 'end_date'], certifications: ['issued', 'expires'],
  units: ['reg_expiry', 'cvip_expiry', 'last_service_date', 'service_due_date'], people: ['licence_expiry'],
  events: ['at'], meter_readings: ['at'], inspections: ['at'],
  opportunities: ['next_date', 'closed_at', 'created_at'], sales_activities: ['at'],
  messages: ['received_at', 'sorted_at'], card_transactions: ['posted_at'],
  field_tickets: ['work_date', 'start_at', 'end_at', 'signed_at', 'approved_at', 'created_at', 'updated_at'],
  ticket_log: ['at'], ticket_photos: ['created_at'], invoices: ['issue_date', 'due_date', 'paid_at', 'created_at', 'updated_at'],
  costs: ['cost_date', 'created_at'], captures: ['created_at'], posts: ['created_at'], comments: ['created_at'],
  safety_forms: ['form_date', 'happened_at', 'reviewed_at', 'created_at', 'updated_at'], safety_actions: ['due_date', 'done_at', 'created_at'],
  timesheets: ['work_date', 'start_at', 'end_at', 'submitted_at', 'approved_at', 'exported_at', 'created_at', 'updated_at'], pay_exports: ['period_start', 'period_end', 'created_at'],
  tickets: ['work_date', 'imported_at'], import_batches: ['created_at'],
  // report_schedules.next_run_at is real clock time and must not move with the demo, or it never comes due.
  report_schedules: ['created_at'], quotes: ['est_date', 'valid_until', 'sent_at', 'accepted_at', 'created_at', 'updated_at'], tasks: ['due_date', 'done_at', 'reminded_at', 'created_at'], contacts: ['last_touch', 'created_at'], report_runs: ['period_from', 'period_to', 'approved_at', 'created_at', 'sent_at'],
  observations: ['at', 'work_date', 'created_at'], job_photos: ['taken_at', 'work_date', 'created_at'], job_reports: ['work_date', 'approved_at', 'shared_at', 'created_at', 'updated_at'], job_summaries: ['created_at'], documents: ['created_at'], route_stops: ['day', 'created_at'],
  loadout_items: ['created_at', 'updated_at'], dispatch_offers: ['sent_at', 'responded_at', 'created_at'], person_kit: ['created_at'],
  assets: ['out_at', 'created_at', 'updated_at'], items: ['created_at', 'updated_at'], stock: ['counted_at'], stock_moves: ['at'], files: ['created_at'],
};
const DAY = 86400_000;
export function shiftValue(v: unknown, days: number): string | null {
  if (typeof v !== 'string' || !v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(Date.parse(v + 'T12:00:00Z') + days * DAY).toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return new Date(Date.parse(v + ':00Z') + days * DAY).toISOString().slice(0, 16);
  const t = Date.parse(v); if (!Number.isFinite(t)) return null;
  return new Date(t + days * DAY).toISOString();
}

async function shiftDb(db: D1Database, days: number) {
  const out: Record<string, number> = {};
  for (const [table, cols] of Object.entries(COLUMNS)) {
    let rows: any[];
    try { rows = (await db.prepare(`SELECT id, ${cols.join(', ')} FROM ${table}`).all<any>()).results; } catch { continue; }   // table or column not in this database
    const st: D1PreparedStatement[] = [];
    for (const r of rows) {
      const set: string[] = [], vals: unknown[] = [];
      for (const c of cols) { const nv = shiftValue(r[c], days); if (nv !== null) { set.push(`${c}=?`); vals.push(nv); } }
      if (set.length) st.push(db.prepare(`UPDATE ${table} SET ${set.join(', ')} WHERE id=?`).bind(...vals, r.id));
    }
    for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
    out[table] = st.length;
  }
  // Signature times live inside the crew JSON on safety forms.
  const forms = (await db.prepare('SELECT id, crew FROM safety_forms').all<any>().catch(() => ({ results: [] as any[] }))).results;
  const fs: D1PreparedStatement[] = [];
  for (const f of forms) { let crew: any[] = []; try { crew = JSON.parse(f.crew || '[]'); } catch { continue; } if (!crew.some(c => c.signed_at)) continue; fs.push(db.prepare('UPDATE safety_forms SET crew=? WHERE id=?').bind(JSON.stringify(crew.map(c => ({ ...c, signed_at: shiftValue(c.signed_at, days) ?? c.signed_at }))), f.id)); }
  for (let i = 0; i < fs.length; i += 100) await db.batch(fs.slice(i, i + 100));
  await db.prepare('DELETE FROM briefs').run().catch(() => {});   // written fresh for the new day
  // Tidy: an inbox forward logged more than once (rules re-run over the same email) shows once on the job.
  await db.prepare(`DELETE FROM event_links WHERE event_id IN (SELECT e.id FROM events e WHERE e.kind='email' AND e.actor='Inbox rules' AND e.id > (SELECT MIN(e2.id) FROM events e2 WHERE e2.kind='email' AND e2.actor='Inbox rules' AND e2.title=e.title AND e2.at=e.at))`).run().catch(() => {});
  await db.prepare(`DELETE FROM events WHERE kind='email' AND actor='Inbox rules' AND id NOT IN (SELECT event_id FROM event_links)`).run().catch(() => {});
  return out;
}

/** Move every presentation company forward to today. Safe to run any number of times a day. */
export async function rollDemo(env: Env, onlyCompany?: string) {
  const cos = (await env.DB.prepare('SELECT id, timezone, db_binding, settings FROM companies').all<any>()).results;
  const done: any[] = [];
  for (const co of cos) {
    if (onlyCompany && co.id !== onlyCompany) continue;
    let s: any = {}; try { s = JSON.parse(co.settings || '{}'); } catch { /* */ }
    if (!s.presentation) continue;
    const db = companyDb(env, co.db_binding); if (!db) continue;
    const today = localToday(co.timezone || 'America/Edmonton');
    // First run: the sample's "today" is the local day it was loaded.
    let anchor: string = s.demoAnchor ?? '';
    if (!anchor) {
      const r = await db.prepare(`SELECT MAX(created_at) at FROM jobs WHERE sample=1`).first<any>();
      anchor = r?.at ? new Intl.DateTimeFormat('en-CA', { timeZone: co.timezone || 'America/Edmonton', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(r.at)) : today;
    }
    const days = Math.round((Date.parse(today) - Date.parse(anchor)) / DAY);
    if (days > 0) {
      const counts = await shiftDb(db, days);
      done.push({ company: co.id, days, counts });
    }
    // Pay periods move with the dates, so exported and approved days stay inside their periods.
    const pay = s.pay && days > 0 ? { ...s.pay, anchor: shiftValue(s.pay.anchor, days) ?? s.pay.anchor } : s.pay;
    await env.DB.prepare('UPDATE companies SET settings=? WHERE id=?').bind(JSON.stringify({ ...s, ...(pay ? { pay } : {}), demoAnchor: today }), co.id).run();
  }
  return done;
}
