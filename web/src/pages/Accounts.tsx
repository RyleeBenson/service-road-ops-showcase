// Follow-ups, and the account cards on a customer page: health, people, follow-ups, activity (with email filed
// automatically) and a cited next step a person can turn into a follow-up.
import { useEffect, useState } from 'react';
import { api, fmtInt } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, plural, dayLabel } from '../ops';

const SRC: Record<string, string> = { manual: '', email: 'from an email', suggestion: 'suggested', service: 'service due' };
export const HEALTH: Record<string, [string, string]> = { at_risk: ['At risk', 'red'], watch: ['Watch', 'amber'], healthy: ['Healthy', 'green'], new: ['New', ''] };
const $ = (n: number) => `$${fmtInt(Math.round(n))}`;
const dueLabel = (d: string, today: string) => d === today ? 'Today' : d < today ? `${dayLabel(d, { month: 'short', day: 'numeric' })} · late` : dayLabel(d, { weekday: 'short', month: 'short', day: 'numeric' });

export function TaskRow({ k, today, onChange, showAccount = true }: { k: any; today: string; onChange: () => void; showAccount?: boolean }) {
  const { go } = useRoute();
  const [busy, setBusy] = useState(false);
  async function done() { setBusy(true); try { await api(`/api/ops/accounts/tasks/${k.id}`, { method: 'PATCH', json: { done: !k.done_at } }); onChange(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  async function snooze(days: number) { const d = new Date(Date.parse(today + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10); try { await api(`/api/ops/accounts/tasks/${k.id}`, { method: 'PATCH', json: { due_date: d } }); onChange(); } catch (e: any) { toast(e.message); } }
  return (
    <div className="hrow task-row">
      <input type="checkbox" checked={!!k.done_at} disabled={busy} onChange={done} aria-label="Done" />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="small" style={{ fontWeight: 550, textDecoration: k.done_at ? 'line-through' : undefined }}>{k.title}</div>
        <div className="tiny mute">
          {showAccount && (k.customer || k.opportunity) && <><a className="click" onClick={() => k.customer_id && go(`/customers/${k.customer_id}`)}>{k.customer ?? k.opportunity}</a>{' · '}</>}
          {[k.contact, k.owner || 'anyone', SRC[k.source]].filter(Boolean).join(' · ')}
        </div>
      </div>
      <div style={{ textAlign: 'right', flex: 'none' }}>
        <div className="tiny" style={{ color: k.overdue ? 'var(--red)' : k.due_date === today ? 'var(--ink)' : 'var(--mute)', fontWeight: k.overdue || k.due_date === today ? 600 : 400 }}>{dueLabel(k.due_date, today)}</div>
        {!k.done_at && <button className="linkbtn tiny" onClick={() => snooze(k.due_date < today ? 1 : 2)}>later</button>}
      </div>
    </div>
  );
}

export function NewTask({ customerId, contacts, initial, onDone }: { customerId?: string; contacts?: any[]; initial?: { title?: string; due_date?: string; contact_id?: string | null; notes?: string; source?: string }; onDone: () => void }) {
  const { meta } = useMeta();
  const [title, setTitle] = useState(initial?.title ?? ''), [due, setDue] = useState(initial?.due_date ?? meta?.today ?? ''), [contact, setContact] = useState(initial?.contact_id ?? ''), [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { await api('/api/ops/accounts/tasks', { method: 'POST', json: { title, due_date: due, customer_id: customerId, contact_id: contact || undefined, notes: initial?.notes, source: initial?.source } }); toast('Follow-up added'); onDone(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  return (
    <div className="sheet-b row wrap" style={{ gap: 6, borderTop: '1px solid var(--rule-2)' }}>
      <input className="input" style={{ flex: '2 1 200px' }} placeholder="Follow up on…" value={title} onChange={e => setTitle(e.target.value)} onKeyDown={e => e.key === 'Enter' && title && save()} />
      {contacts && contacts.length > 0 && <select className="input" style={{ flex: '1 1 120px' }} value={contact} onChange={e => setContact(e.target.value)}><option value="">No contact</option>{contacts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
      <input className="input mono" type="date" style={{ flex: '0 0 150px' }} value={due} onChange={e => setDue(e.target.value)} />
      <button className="btn sm" onClick={save} disabled={busy || !title}>{busy ? 'Adding…' : 'Add'}</button>
    </div>
  );
}

/** /tasks: my follow-ups (owner and office can see everyone's). */
export default function Tasks() {
  const { meta } = useMeta();
  const [scope, setScope] = useState('mine'), [d, setD] = useState<any>(null), [showDone, setShowDone] = useState(false), [adding, setAdding] = useState(false);
  const load = () => api(`/api/ops/accounts/tasks?scope=${scope}${showDone ? '&done=1' : ''}`).then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, [scope, showDone]);
  if (!meta) return null;
  const late = d?.tasks.filter((k: any) => k.overdue) ?? [], today = d?.tasks.filter((k: any) => k.due_date === d.today) ?? [], later = d?.tasks.filter((k: any) => k.due_date > d.today) ?? [];
  const Group = ({ title, list }: { title: string; list: any[] }) => list.length ? <div className="sheet" style={{ marginTop: 14 }}><div className="sheet-h"><h2>{title}</h2><span className="tiny mute">{list.length}</span></div>{list.map(k => <TaskRow key={k.id} k={k} today={d.today} onChange={load} />)}</div> : null;
  return (
    <>
      <div className="head"><div><div className="eyebrow">{meta.company.name}</div><h1 style={{ marginTop: 6 }}>Follow-ups</h1><p>{d ? (d.tasks.length ? `${plural(today.length, 'follow-up')} due today${late.length ? `, ${late.length} late` : ''}.` : 'Nothing to follow up on.') : 'Loading…'} A reminder goes to your phone the morning each one is due.</p></div><button className="btn" onClick={() => setAdding(!adding)}>New follow-up</button></div>
      <div className="filters">
        {d?.can_all && <div className="seg">{[['mine', 'Mine'], ['all', 'Everyone']].map(([k, l]) => <button key={k} className={scope === k ? 'on' : ''} onClick={() => setScope(k)}>{l}</button>)}</div>}
        <span className="sp" /><label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} />Show done</label>
      </div>
      {adding && <div className="sheet"><NewTask onDone={() => { setAdding(false); load(); }} /></div>}
      {!d ? <Skeleton rows={6} /> : showDone ? <Group title="Done" list={d.tasks} /> : !d.tasks.length ? <div className="sheet empty" style={{ marginTop: 14 }}>All caught up.</div> : <><Group title="Late" list={late} /><Group title="Today" list={today} /><Group title="Coming up" list={later} /></>}
    </>
  );
}

/** The account cards on a customer page. */
export function AccountCards({ customerId, contacts, sites, onChange }: { customerId: string; contacts: any[]; sites: any[]; onChange: () => void }) {
  const { meta } = useMeta();
  const [h, setH] = useState<any>(null), [tasks, setTasks] = useState<any>(null), [next, setNext] = useState<any>(null), [busy, setBusy] = useState(false), [adding, setAdding] = useState<any>(null);
  const crm = can(meta, 'crm'), canTasks = can(meta, 'tasks');
  const load = () => {
    if (crm) api(`/api/ops/accounts/health/${customerId}`).then(setH).catch(() => {});
    if (canTasks) api(`/api/ops/accounts/tasks?scope=all&customer=${customerId}`).then(setTasks).catch(() => api(`/api/ops/accounts/tasks?customer=${customerId}`).then(setTasks).catch(() => {}));
  };
  useEffect(() => { load(); }, [customerId]);
  async function suggest() { setBusy(true); try { setNext(await api(`/api/ops/accounts/health/${customerId}/next`, { method: 'POST' })); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  if (!crm && !canTasks) return null;
  const x = h?.health;
  const why = (s: string) => s.split(/(\[S\d+\])/).map((p, i) => { const m = p.match(/^\[(S\d+)\]$/); const src = m && next?.sources.find((q: any) => q.ref === m[1]); return src ? <Link key={i} to={src.url} className="cite">{src.label}</Link> : <span key={i}>{p}</span>; });
  return (
    <>
      {crm && <div className="sheet">
        <div className="sheet-h"><h2>Account health</h2>{x && <span className={`pill ${HEALTH[x.status][1]}`}>{HEALTH[x.status][0]}</span>}</div>
        {!x ? <div className="sheet-b"><Skeleton rows={3} /></div> : <div className="sheet-b stack" style={{ gap: 8 }}>
          <div className="grid g3" style={{ gap: 8 }}>
            <div><div className="eyebrow">Revenue · 90 days</div><div className="v" style={{ fontSize: 18 }}>{$(x.revenue90)}</div><div className="tiny mute">{x.trend == null ? 'no earlier work' : `${x.trend >= 0 ? 'up' : 'down'} ${Math.abs(x.trend)}% on the 90 before`}</div></div>
            <div><div className="eyebrow">Last / next job</div><div className="small" style={{ marginTop: 4 }}>{x.lastJob ?? '–'} / {x.nextJob ?? 'nothing booked'}</div><div className="tiny mute">{x.jobsNext30} in the next 30 days</div></div>
            <div><div className="eyebrow">Owed, overdue</div><div className="v" style={{ fontSize: 18, color: x.overdueOldestDays > 60 ? 'var(--red)' : x.overdue ? 'var(--amber)' : undefined }}>{$(x.overdue)}</div><div className="tiny mute">{x.avgDaysLate != null ? `usually pays ${x.avgDaysLate} days late` : 'no paid invoices yet'}</div></div>
          </div>
          {x.reasons.length > 0 && <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{x.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>}
          {x.serviceDue.map((s: any) => <div key={s.site_id} className="hrow" style={{ padding: '8px 0' }}><div className="small"><b>{s.site}</b> is usually serviced every {s.every} days; it has been {s.since}.</div><button className="btn ghost sm" onClick={() => setAdding({ title: `Offer to book the next service at ${s.site}`, source: 'service' })}>Follow up</button></div>)}
          <div className="tiny mute">Last sales contact {x.lastTouch ? dayLabel(x.lastTouch.slice(0, 10), { month: 'short', day: 'numeric' }) : 'never'} · {plural(x.openTasks, 'open follow-up')} · {plural(x.openDeals, 'open deal')}</div>
          <div className="next-step">
            {!next ? <button className="btn ghost sm" onClick={suggest} disabled={busy}>{busy ? 'Thinking…' : 'Suggest a next step'}</button> : <div className="stack" style={{ gap: 6 }}>
              <div className="small"><b>{next.action}</b></div>
              <div className="tiny ink-2">{why(next.why)}</div>
              <div className="row" style={{ gap: 6 }}><button className="btn sm" onClick={() => setAdding({ title: next.action, due_date: next.due_date, contact_id: next.contact_id, source: 'suggestion', notes: next.why.replace(/\[S\d+\]/g, '') })}>Make it a follow-up</button><button className="btn ghost sm" onClick={() => setNext(null)}>Dismiss</button><span className="tiny mute">{next.ai ? 'Suggested by AI from the records linked' : 'From the records linked'}</span></div>
            </div>}
          </div>
        </div>}
      </div>}
      {canTasks && <div className="sheet">
        <div className="sheet-h"><h2>Follow-ups</h2><button className="btn ghost sm" onClick={() => setAdding(adding ? null : {})}>{adding ? 'Close' : 'Add'}</button></div>
        {adding && <NewTask key={JSON.stringify(adding)} customerId={customerId} contacts={contacts} initial={adding} onDone={() => { setAdding(null); setNext(null); load(); onChange(); }} />}
        {!tasks ? <div className="sheet-b"><Skeleton rows={2} /></div> : !tasks.tasks.length ? <div className="sheet-b small mute">Nothing open.</div> : tasks.tasks.map((k: any) => <TaskRow key={k.id} k={k} today={tasks.today} onChange={load} showAccount={false} />)}
      </div>}
      {crm && h && <div className="sheet">
        <div className="sheet-h"><h2>Sales activity</h2><span className="tiny mute">emails file themselves</span></div>
        {!h.activities.length ? <div className="sheet-b small mute">Nothing logged yet.</div> : <div style={{ maxHeight: 340, overflowY: 'auto' }}>{h.activities.map((a: any) => <div key={a.id} className="hrow"><div style={{ minWidth: 0 }}><div className="small">{a.summary}</div><div className="tiny mute">{a.kind}{a.contact ? ` · ${a.contact}` : ''}{a.auto ? ' · filed from the inbox' : ` · ${a.by}`}{a.outcome ? ` · ${a.outcome}` : ''}</div></div><div className="tiny mute" style={{ flex: 'none' }}>{dayLabel(a.at.slice(0, 10), { month: 'short', day: 'numeric' })}</div></div>)}</div>}
      </div>}
      <People customerId={customerId} contacts={contacts} sites={sites} onChange={onChange} />
    </>
  );
}

function People({ customerId, contacts, sites, onChange }: { customerId: string; contacts: any[]; sites: any[]; onChange: () => void }) {
  const { meta } = useMeta();
  const write = can(meta, 'customers.write');
  const blank = { name: '', role: '', phone: '', email: '' };
  const [f, setF] = useState(blank), [edit, setEdit] = useState<string | null>(null);
  async function add() { try { await api('/api/ops/accounts/contacts', { method: 'POST', json: { ...f, customer_id: customerId } }); setF(blank); onChange(); } catch (e: any) { toast(e.message); } }
  async function save(id: string, v: any) { try { await api(`/api/ops/accounts/contacts/${id}`, { method: 'PATCH', json: v }); setEdit(null); onChange(); } catch (e: any) { toast(e.message); } }
  const siteName = (id: string) => sites.find(s => s.id === id)?.name ?? id;
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>People</h2><span className="tiny mute">{contacts.length}</span></div>
      {!contacts.length ? <div className="sheet-b small mute">No contacts yet.</div> : contacts.map(x => edit === x.id ? <ContactEdit key={x.id} x={x} sites={sites} onSave={v => save(x.id, v)} onCancel={() => setEdit(null)} /> : (
        <div key={x.id} className={`hrow ${write ? 'click' : ''}`} onClick={() => write && setEdit(x.id)}>
          <div style={{ minWidth: 0 }}><b className="small">{x.name}</b><div className="tiny mute">{x.role || 'No role'}{JSON.parse(x.site_ids || '[]').length ? ` · looks after ${JSON.parse(x.site_ids).map(siteName).join(', ')}` : ''}{x.last_touch ? ` · last contact ${x.last_touch.slice(0, 10)}` : ''}</div></div>
          <div className="small" style={{ textAlign: 'right', flex: 'none' }} onClick={e => e.stopPropagation()}>{x.phone && <a href={`tel:${x.phone}`}>{x.phone}</a>}{x.email && <div className="tiny"><a href={`mailto:${x.email}`}>{x.email}</a></div>}</div>
        </div>))}
      {write && <div className="sheet-b row wrap" style={{ gap: 6, borderTop: '1px solid var(--rule-2)' }}>
        <input className="input" style={{ flex: '1 1 120px' }} placeholder="Name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
        <input className="input" style={{ flex: '1 1 110px' }} placeholder="Role" value={f.role} onChange={e => setF({ ...f, role: e.target.value })} />
        <input className="input" style={{ flex: '1 1 110px' }} placeholder="Phone" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} />
        <input className="input" style={{ flex: '1 1 150px' }} placeholder="Email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} />
        <button className="btn sm" onClick={add} disabled={!f.name}>Add</button>
      </div>}
    </div>
  );
}
function ContactEdit({ x, sites, onSave, onCancel }: { x: any; sites: any[]; onSave: (v: any) => void; onCancel: () => void }) {
  const [v, setV] = useState({ name: x.name, role: x.role, phone: x.phone, email: x.email, notes: x.notes ?? '', site_ids: JSON.parse(x.site_ids || '[]') as string[] });
  return (
    <div className="sheet-b stack" style={{ gap: 6, background: 'var(--paper)' }}>
      <div className="row wrap" style={{ gap: 6 }}>{(['name', 'role', 'phone', 'email'] as const).map(k => <input key={k} className="input" style={{ flex: '1 1 120px' }} placeholder={k} value={v[k]} onChange={e => setV({ ...v, [k]: e.target.value })} />)}</div>
      {sites.length > 0 && <div className="chips">{sites.map(s => <button key={s.id} className={`chip ${v.site_ids.includes(s.id) ? 'on' : ''}`} onClick={() => setV({ ...v, site_ids: v.site_ids.includes(s.id) ? v.site_ids.filter(i => i !== s.id) : [...v.site_ids, s.id] })}>{s.name}</button>)}</div>}
      <input className="input" placeholder="Notes" value={v.notes} onChange={e => setV({ ...v, notes: e.target.value })} />
      <div className="row" style={{ gap: 6 }}><button className="btn sm" onClick={() => onSave(v)}>Save</button><button className="btn ghost sm" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

/** Home: today's follow-ups. */
export function FollowUpsCard() {
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const load = () => api('/api/ops/accounts/tasks').then(setD).catch(() => setD({ tasks: [] }));
  useEffect(() => { load(); }, []);
  const list = d?.tasks.filter((k: any) => k.due_date <= d.today) ?? [];
  if (!d || !list.length) return null;
  return <div className="sheet"><div className="sheet-h"><h2>Your follow-ups today</h2><button className="linkbtn tiny" onClick={() => go('/tasks')}>All</button></div>{list.slice(0, 6).map((k: any) => <TaskRow key={k.id} k={k} today={d.today} onChange={load} />)}</div>;
}
