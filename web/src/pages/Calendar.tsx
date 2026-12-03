// Calendar: jobs, shop days, time off, ticket/CVIP expiries and invoices due, by month or week.
// Drag a job to another day and its trucks and crew move with it (checked like any booking).
// Type "Kyle off Thursday" or paste a request to add it. Subscribe to keep it on your phone's calendar.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useRoute, toast } from '../ui';
import { useMeta, can, addDays, dayLabel } from '../ops';
import { CaptureBox, Review } from './Capture';

const startOfWeek = (d: string) => { const wd = (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7; return addDays(d, -wd); };
const KIND_LABEL: Record<string, string> = { job: 'Jobs', shop: 'Shop', off: 'Time off', expiry: 'Expiries', invoice: 'Invoices due' };

export default function Calendar() {
  const { meta } = useMeta(); const { go } = useRoute();
  const [view, setView] = useState<'month' | 'week'>(() => matchMedia('(max-width: 860px)').matches ? 'week' : 'month');
  const [anchor, setAnchor] = useState(meta?.today ?? '');
  const [d, setD] = useState<any>(null);
  const [show, setShow] = useState<Record<string, boolean>>({ job: true, shop: true, off: true, expiry: true, invoice: true });
  const [drag, setDrag] = useState<any>(null);
  const [over, setOver] = useState('');
  const [adding, setAdding] = useState<any>(null);
  const [quick, setQuick] = useState(false);
  const [feeds, setFeeds] = useState(false);
  const first = view === 'month' ? startOfWeek(anchor.slice(0, 8) + '01') : startOfWeek(anchor);
  const days = view === 'month' ? 42 : 7;
  const load = () => api(`/api/ops/calendar?from=${first}&to=${addDays(first, days - 1)}`).then(setD).catch(e => toast(e.message));
  useEffect(() => { if (anchor) load(); }, [first, days]);
  useEffect(() => { if (meta && !anchor) setAnchor(meta.today); }, [meta]);
  if (!meta || !anchor) return null;
  const month = anchor.slice(0, 7);
  const evs = (day: string) => (d?.events ?? []).filter((e: any) => show[e.kind] && (e.date === day || (e.end_date && e.date < day && e.end_date >= day))).sort((a: any, b: any) => (a.kind === 'job' ? 0 : 1) - (b.kind === 'job' ? 0 : 1) || (a.start ?? '').localeCompare(b.start ?? ''));
  async function move(e: any, day: string, force = false) {
    try { const r = await api('/api/ops/calendar/move', { method: 'POST', json: { job_id: e.job_id, date: day, force } }); toast(`${e.title.split(' ')[0]} moved to ${dayLabel(day, { weekday: 'short', month: 'short', day: 'numeric' })}${r.warnings?.length ? ` · ${r.warnings.length} warning${r.warnings.length > 1 ? 's' : ''}` : ''}.`); load(); }
    catch (er: any) {
      if (er.status === 409) { const msg = er.data.conflicts.filter((c: any) => c.level === 'block').map((c: any) => `• ${c.msg}`).join('\n'); if (confirm(`Some trucks or crew can’t go on ${day}:\n${msg}\n\nMove the job anyway and take those trucks off so you can rebook them?`)) move(e, day, true); }
      else toast(er.message);
    }
  }
  const title = view === 'month' ? new Date(anchor + 'T12:00:00Z').toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : `${dayLabel(first, { month: 'short', day: 'numeric' })} – ${dayLabel(addDays(first, 6), { month: 'short', day: 'numeric' })}`;
  const step = (n: number) => setAnchor(view === 'month' ? (() => { const dt = new Date(anchor.slice(0, 8) + '15T12:00:00Z'); dt.setUTCMonth(dt.getUTCMonth() + n); return dt.toISOString().slice(0, 10); })() : addDays(anchor, 7 * n));
  return (
    <>
      <div className="bhead">
        <h1>Calendar</h1>
        <div className="datenav"><button aria-label="Previous" onClick={() => step(-1)}>‹</button><span className="lbl">{title}</span><button aria-label="Next" onClick={() => step(1)}>›</button></div>
        <button className="btn ghost sm" onClick={() => setAnchor(meta.today)}>Today</button>
        <div className="seg"><button className={view === 'month' ? 'on' : ''} onClick={() => setView('month')}>Month</button><button className={view === 'week' ? 'on' : ''} onClick={() => setView('week')}>Week</button></div>
        <span className="sp" />
        <button className="btn ghost sm" onClick={() => setFeeds(true)}>Add to phone calendar</button>
        {meta.role !== 'customer' && meta.role !== 'sales' && <button className="btn sm" onClick={() => setQuick(true)}>+ Add</button>}
      </div>
      <div className="filters cal-legend">{Object.entries(KIND_LABEL).filter(([k]) => k !== 'invoice' || can(meta, 'billing')).map(([k, l]) => <label key={k} className={`chip ev-${k} ${show[k] ? 'on' : ''}`}><input type="checkbox" checked={show[k]} onChange={e => setShow({ ...show, [k]: e.target.checked })} />{l}</label>)}{can(meta, 'book') && <span className="tiny mute">Drag a job to move it and its trucks.</span>}</div>
      <div className={`cal ${view}`}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(w => <div key={w} className="cal-wd">{w}</div>)}
        {Array.from({ length: days }, (_, i) => addDays(first, i)).map(day => {
          const list = evs(day); const max = view === 'month' ? 4 : 50;
          return (
            <div key={day} className={`cal-day ${day.slice(0, 7) !== month && view === 'month' ? 'out' : ''} ${day === meta.today ? 'today' : ''} ${over === day ? 'over' : ''}`}
              onDragOver={e => { if (drag) { e.preventDefault(); setOver(day); } }} onDragLeave={() => setOver('')} onDrop={e => { e.preventDefault(); setOver(''); if (drag && drag.date !== day) move(drag, day); setDrag(null); }}>
              <div className="cal-n">{view === 'week' ? dayLabel(day, { weekday: 'short', month: 'short', day: 'numeric' }) : Number(day.slice(8))}</div>
              {!d ? null : list.slice(0, max).map((e: any) => (
                <div key={e.id + day} className={`ev ev-${e.kind} t-${e.tone ?? ''} ${e.movable && can(meta, 'book') ? 'mv' : ''}`} draggable={!!(e.movable && can(meta, 'book'))} onDragStart={() => setDrag(e)} onDragEnd={() => { setDrag(null); setOver(''); }}
                  onClick={() => e.link && go(e.link)} title={[e.title, e.sub].filter(Boolean).join('\n')} data-peek={e.job_id ? `job:${e.job_id}` : undefined}>
                  {e.start && e.kind === 'job' && <span className="ev-t">{e.start}</span>}<span className="ev-x">{e.title}</span>{view === 'week' && e.sub && <div className="ev-s">{e.sub}</div>}
                </div>
              ))}
              {list.length > max && <button className="ev-more" onClick={() => { setAnchor(day); setView('week'); }}>+{list.length - max} more</button>}
            </div>
          );
        })}
      </div>
      {quick && <>
        <div className="panel-back" onClick={() => { setQuick(false); setAdding(null); }} />
        <div className="panel" role="dialog" aria-label="Add to the calendar">
          <div className="panel-h"><div><div className="eyebrow">Add to the calendar</div><h2>Type it the way you’d say it</h2><div className="tiny mute">“Kyle off next Thursday and Friday” · “V-104 in the shop Monday 8am for brakes” · paste a customer’s text asking for a truck</div></div><button className="x" onClick={() => { setQuick(false); setAdding(null); }}>×</button></div>
          <div className="panel-b">{adding ? <Review r={adding} onDone={res => { setAdding(null); if (res) { setQuick(false); load(); } }} /> : <CaptureBox compact hint="calendar" placeholder="Kyle off next Thursday and Friday" onRead={setAdding} />}</div>
        </div>
      </>}
      {feeds && <Feeds onClose={() => setFeeds(false)} />}
    </>
  );
}

export function Feeds({ onClose, kind, refId, label }: { onClose: () => void; kind?: string; refId?: string; label?: string }) {
  const { meta } = useMeta();
  const [f, setF] = useState<any>(null); const [busy, setBusy] = useState(false);
  const make = async (k: string, ref?: string) => { setBusy(true); try { setF(await api(`/api/ops/${meta?.role === 'customer' ? 'portal/calendar' : 'calendar'}/feeds`, { method: 'POST', json: { kind: k, ref_id: ref } })); } catch (e: any) { toast(e.message); } finally { setBusy(false); } };
  useEffect(() => { if (kind) make(kind, refId); }, []);
  const office = ['owner', 'dispatcher', 'office'].includes(meta?.role ?? '');
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel" role="dialog" aria-label="Add to phone calendar">
        <div className="panel-h"><div><div className="eyebrow">Calendar subscription</div><h2>{f ? f.label : label ?? 'Add to your phone’s calendar'}</h2><div className="tiny mute">Shows in Google, Apple or Outlook calendar and updates by itself when the board changes (most apps refresh every 30 minutes to a few hours).</div></div><button className="x" onClick={onClose}>×</button></div>
        <div className="panel-b">
          {!f ? <div className="stack" style={{ gap: 8 }}>
            <button className="btn" disabled={busy} onClick={() => make('me')}>{meta?.role === 'customer' ? 'Our jobs with you' : meta?.personId ? 'My work (my trucks, sites, times)' : 'All jobs'}</button>
            {office && meta?.personId && <button className="btn ghost" disabled={busy} onClick={() => make('company')}>Every job (whole company)</button>}
          </div> : <div className="stack" style={{ gap: 10 }}>
            <a className="btn" href={f.webcal}>Open in Apple / Outlook calendar</a>
            <a className="btn ghost" href={f.google} target="_blank" rel="noreferrer">Add to Google Calendar</a>
            <div className="field"><label>Or copy the link</label><div className="row"><input className="input" readOnly value={f.url} onFocus={e => e.target.select()} /><button className="btn ghost sm" onClick={() => { navigator.clipboard.writeText(f.url); toast('Copied.'); }}>Copy</button></div><div className="tiny mute">Anyone with this link can see these events. Don’t share it outside the company.</div></div>
          </div>}
        </div>
      </div>
    </>
  );
}
