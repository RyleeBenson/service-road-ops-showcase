// Shared pieces of every entity page: the timeline, key/value facts, status pills.
import { useState, type ReactNode } from 'react';
import { api } from './api';
import { Link, toast } from './ui';
import { useMeta } from './ops';

export interface TEvent { id: number | string; at: string; kind: string; title: string; body: string; actor: string; sample?: number; links: { entity: string; id: string }[] }

export const CATEGORY: Record<string, string> = {
  booked: 'Work', unbooked: 'Work', created: 'Work', request: 'Work', status: 'Status',
  maintenance: 'Maintenance & inspections', cert: 'Tickets & training', 'time-off': 'Time off',
  spend: 'Card spend', email: 'Email', sales: 'Sales', note: 'Notes', sheet: 'Crew sheets', ticket: 'Field tickets', import: 'Records', edit: 'Records',
};
const cat = (k: string) => CATEGORY[k] ?? 'Other';
const ICON: Record<string, string> = { booked: '▸', unbooked: '×', maintenance: '⚙', status: '●', created: '+', import: '↓', note: '✎', cert: '✓', 'time-off': '◐', sheet: '☰', ticket: '$', edit: '·' };
const fmt = (iso: string) => {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString('en-CA', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit', timeZone: 'America/Edmonton' });
};

export function Timeline({ events, entity, id, onAdded, title = 'Timeline' }: { events: TEvent[]; entity: string; id: string; onAdded?: () => void; title?: string }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const counts = new Map<string, number>(); for (const e of events) counts.set(cat(e.kind), (counts.get(cat(e.kind)) ?? 0) + 1);
  const kinds = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  async function add() {
    if (!text.trim()) return;
    setBusy(true);
    try { await api('/api/ops/notes', { method: 'POST', json: { entity, id, text } }); setText(''); onAdded?.(); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  const shown = filter ? events.filter(e => cat(e.kind) === filter) : events;
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>{title}</h2><span className="tiny mute">{events.length} entries</span></div>
      <div className="tl-add"><input className="input"  placeholder="Add a note…" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()} /><button className="btn sm" onClick={add} disabled={busy || !text.trim()}>Add</button></div>
      {kinds.length > 1 && <div className="filters" style={{ padding: '10px 16px 0', marginBottom: 0 }}><button className={`fchip ${!filter ? 'on' : ''}`} onClick={() => setFilter('')}>All {events.length}</button>{kinds.map(k => <button key={k} className={`fchip ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{k} {counts.get(k)}</button>)}</div>}
      {shown.length === 0 ? <div className="empty small">Nothing yet. Bookings, status changes, tickets and notes land here.</div> : (
        <ul className="timeline">
          {shown.map(e => (
            <li key={e.id}>
              <span className={`ic ${e.kind}`}>{ICON[e.kind] ?? '·'}</span>
              <div>
                <div className="tt"><LinkedTitle e={e} self={`${entity}:${id}`} /></div>
                {e.body && <div className="tb">{e.body}</div>}
                <div className="tm">{fmt(e.at)} · {cat(e.kind)}{e.actor ? ` · ${e.actor}` : ''}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Link to the other entities an event touched (e.g. the job from a truck's timeline).
function LinkedTitle({ e, self }: { e: TEvent; self: string }) {
  const job = e.links.find(l => l.entity === 'job' && `${l.entity}:${l.id}` !== self);
  return <>{e.title}{job && <> · <Link to={`/jobs/${job.id}`} className="small mute">open job</Link></>}</>;
}

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return <div className="kv">{rows.filter(r => r[1] !== undefined).map(([k, v]) => [<div key={k + 'k'}>{k}</div>, <div key={k + 'v'}>{v === null || v === '' ? <span className="faint">—</span> : v}</div>])}</div>;
}

export function Expiry({ date, today, warnDays = 30 }: { date: string | null; today: string; warnDays?: number }) {
  if (!date) return <span className="faint">—</span>;
  const days = Math.round((Date.parse(date + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 86400_000);
  if (days < 0) return <span className="pill red">Expired {date}</span>;
  if (days <= warnDays) return <span className="pill amber">{date} · {days} d</span>;
  return <span>{date}</span>;
}

export function SampleTag({ on }: { on?: number | boolean }) { const { meta } = useMeta(); return on && !meta?.settings.presentation ? <span className="sample-flag" title="Sample record: replace with real data from Import">Sample</span> : null; }
