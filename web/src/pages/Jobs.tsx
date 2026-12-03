// Jobs: the list, each job's page, and the new-job form used from the board.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, addDays, dayLabel, typeLabel, hm, JOB_STATUS } from '../ops';
import { KV, SampleTag } from '../entity';
import { Comments } from './Team';
import { JobStory } from './Field';
import { RoadReport } from './Roads';
import { LoadoutPanel } from './Loadout';

export default function Jobs() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('open');
  const [adding, setAdding] = useState(false);
  const [range, setRange] = useState<'week' | 'past' | 'all'>('week');
  const load = () => {
    if (!meta) return;
    const from = range === 'past' ? addDays(meta.today, -30) : range === 'all' ? addDays(meta.today, -365) : addDays(meta.today, -1);
    const to = range === 'past' ? addDays(meta.today, -1) : addDays(meta.today, range === 'all' ? 365 : 13);
    api(`/api/ops/jobs?from=${from}&to=${to}`).then(setD);
  };
  useEffect(load, [range, meta?.today]);
  if (!meta) return null;
  const rows = (d?.jobs ?? []).filter((j: any) => (status === 'open' ? !['complete', 'ticketed', 'invoiced', 'cancelled'].includes(j.status) : status ? j.status === status : true)
    && (!q || `${j.number} ${j.customer} ${j.title} ${j.lsd ?? ''} ${j.units ?? ''}`.toLowerCase().includes(q.toLowerCase())));
  const byDay = new Map<string, any[]>(); for (const j of rows) byDay.set(j.req_date, [...(byDay.get(j.req_date) ?? []), j]);
  return (
    <>
      <div className="head">
        <div><h1>Jobs</h1></div>
        {can(meta, 'jobs.write') && <button className="btn" onClick={() => setAdding(true)}>+ New job</button>}
      </div>
      <div className="filters">
        <div className="seg"><button className={range === 'week' ? 'on' : ''} onClick={() => setRange('week')}>Next 2 weeks</button><button className={range === 'past' ? 'on' : ''} onClick={() => setRange('past')}>Past 30 days</button><button className={range === 'all' ? 'on' : ''} onClick={() => setRange('all')}>All</button></div>
        <select className="select sm" style={{ width: 'auto', maxWidth: 170 }} value={status} onChange={e => setStatus(e.target.value)}><option value="open">Open</option><option value="">All statuses</option>{Object.entries(JOB_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
        <span className="sp" />
        <input className="input sm" style={{ maxWidth: 260 }} placeholder="Search job, customer, LSD, unit…" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      <div className="sheet scroll-x">
        {!d ? <Skeleton rows={10} /> : rows.length === 0 ? <div className="empty">No jobs match.</div> : (
          <table className="log cards">
            <thead><tr><th>Job</th><th>Customer · site</th><th>When</th><th>Needs</th><th>Units</th><th>Status</th></tr></thead>
            <tbody>{[...byDay.entries()].map(([day, js]) => [
              <tr key={day}><td colSpan={6} style={{ background: 'var(--paper)', fontSize: 12, fontWeight: 700, color: 'var(--ink-2)', padding: '6px 16px' }}>{dayLabel(day)}{day === meta.today ? ' · Today' : ''}<Link to={`/board?d=${day}`} className="small mute" > · board</Link></td></tr>,
              ...js.map((j: any) => (
                <tr key={j.id} className="click" onClick={() => go(`/jobs/${j.id}`)}>
                  <td><b className="mono" data-peek={`job:${j.id}`}>{j.number}</b>{j.priority === 'urgent' && <> <span className="pill red">Urgent</span></>}<div className="small">{j.title}</div></td>
                  <td><span data-peek={`customer:${j.customer_id}`}>{j.customer}</span><div className="tiny mono mute">{j.lsd ?? ''}</div></td>
                  <td className="small">{j.req_start} · {j.hours} h</td>
                  <td className="small">{JSON.parse(j.needs || '[]').map((n: any) => `${typeLabel(meta.types, n.type)}${n.qty > 1 ? ` ×${n.qty}` : ''}`).join(', ')}</td>
                  <td className="small mono">{j.units ?? <span className="faint">—</span>}</td>
                  <td><span className={`pill ${JOB_STATUS[j.status]?.tone ?? ''}`}>{JOB_STATUS[j.status]?.label ?? j.status}</span></td>
                </tr>
              )),
            ])}</tbody>
          </table>
        )}
      </div>
      {adding && <JobForm date={meta.today} onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); go(`/jobs/${id}`); }} />}
    </>
  );
}

export function JobPage({ id }: { id: string }) {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const load = () => api(`/api/ops/jobs/${id}`).then(setD).catch(e => setErr(e.message));
  useEffect(() => { load(); }, [id]);
  if (err) return <div className="empty"><h1>{err}</h1><Link to="/jobs">Back to jobs</Link></div>;
  if (!d || !meta) return <Skeleton rows={8} />;
  const j = d.job;
  const st = JOB_STATUS[j.status] ?? { label: j.status, tone: '' };
  const flow = ['requested', 'scheduled', 'dispatched', 'on_site', 'complete', 'ticketed', 'invoiced'];
  const nextStatus = flow[flow.indexOf(j.status) + 1];
  async function setStatus(s: string) {
    if (s === 'cancelled' && !confirm(`Cancel ${j.number}? Its units and crew are released.`)) return;
    try { await api(`/api/ops/jobs/${j.id}`, { method: 'PATCH', json: { status: s } }); toast(`${j.number} ${JOB_STATUS[s].label.toLowerCase()}.`); load(); } catch (e: any) { toast(e.message); }
  }
  const booked = (type: string) => d.bookings.filter((b: any) => b.type === type).length;
  return (
    <>
      <div className="ent-head">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="crumb"><Link to="/jobs">Jobs</Link> / <Link to={`/customers/${j.customer_id}`}>{j.customer}</Link></div>
          <div className="row wrap"><h1>{j.number}</h1><span className={`pill ${st.tone}`}>{st.label}</span>{j.priority === 'urgent' && <span className="pill red">Urgent</span>}<SampleTag on={j.sample} /></div>
          <div style={{ marginTop: 4, fontSize: 16 }}>{j.title}</div>
          <div className="mute small">{dayLabel(j.req_date)} · {j.req_start}, {j.hours} h</div>
        </div>
        <div className="row wrap noprint">
          <Link to={`/board?d=${j.req_date}`} className="btn ghost sm">Open on board</Link>
          {can(meta, 'jobs.write') && nextStatus && j.status !== 'cancelled' && <button className="btn sm" onClick={() => setStatus(nextStatus)}>Mark {JOB_STATUS[nextStatus].label.toLowerCase()}</button>}
          {can(meta, 'jobs.write') && !['cancelled', 'invoiced'].includes(j.status) && <button className="btn ghost sm" onClick={() => setStatus('cancelled')}>Cancel job</button>}
        </div>
      </div>
      <div className="ent-grid">
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Units and crew</h2><div className="row">{j.needs.map((n: any) => <span key={n.type} className={`need ${booked(n.type) >= n.qty ? 'ok' : ''}`}>{typeLabel(meta.types, n.type)} {booked(n.type)}/{n.qty}</span>)}</div></div>
            {d.bookings.length === 0 ? <div className="empty small">Nothing booked yet. <Link to={`/board?d=${j.req_date}`}><b>Schedule it on the board</b></Link>, where Suggest picks the best free, qualified unit and crew.</div> : (
              <table className="log"><tbody>{d.bookings.map((b: any) => (
                <tr key={b.id}>
                  <td style={{ width: 120 }}><Link to={`/fleet/${b.unit_id}`}><b className="mono">{b.unit_no}</b></Link><div className="tiny mute">{typeLabel(meta.types, b.type)}</div></td>
                  <td>{b.crew.length ? b.crew.map((c: any) => <div key={c.person_id}><Link to={`/people/${c.person_id}`}>{c.name}</Link> <span className="tiny mute">{c.role}{c.phone ? ` · ${c.phone}` : ''}</span></div>) : <span className="pill amber">No crew yet</span>}</td>
                  <td className="small n">{b.start_at.slice(0, 10) !== j.req_date ? b.start_at.slice(5, 10) + ' ' : ''}{hm(b.start_at)}–{hm(b.end_at)}</td>
                </tr>))}</tbody></table>
            )}
            {d.bookings.filter((b: any) => can(meta, 'book') || meta.role === 'office' || (meta.role === 'field' && b.crew.some((c: any) => c.person_id === meta.personId))).map((b: any) => <div key={'lo' + b.id}><div className="sheet-b tiny mute" style={{ paddingBottom: 0 }}><b className="mono">{b.unit_no}</b> load</div><LoadoutPanel bookingId={b.id} /></div>)}
          </div>
          <JobStory id={j.id} onChanged={load} />
          <Comments entity="job" id={j.id} />
          <RoadReport jobId={j.id} />
        </div>
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Site</h2>{j.lat != null && <a className="small mute" href={`https://www.google.com/maps/dir/?api=1&destination=${j.lat},${j.lon}`} target="_blank" rel="noreferrer">Directions</a>}</div>
            {j.lat != null && <img src={`/api/sat?lat=${j.lat}&lon=${j.lon}&z=15`} alt="" style={{ width: '100%', aspectRatio: '16/9', objectFit: 'cover', display: 'block', background: 'var(--rule-2)' }} />}
            <KV rows={[['Site', j.site_name], ['LSD', j.lsd ? <span className="mono">{j.lsd}</span> : null], ['Facility', j.facility_id ? <span className="mono">{j.facility_id}</span> : null], ['GPS', j.lat != null ? <span className="mono">{j.lat.toFixed(5)}, {j.lon.toFixed(5)}</span> : null], ['Access', j.access_notes || null]]} />
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Work order</h2></div>
            <KV rows={[['Customer', <Link to={`/customers/${j.customer_id}`}>{j.customer}</Link>], ['Contact', j.contact_name ? <>{j.contact_name}{j.contact_phone && <div><a href={`tel:${j.contact_phone}`}>{j.contact_phone}</a></div>}</> : null], ['PO', j.po || null], ['Crew per unit', j.crew_size], ['Scope', j.scope ? <span className="small">{j.scope}</span> : null], ['Notes', j.notes || null]]} />
          </div>
        </div>
      </div>
    </>
  );
}

export function JobForm({ date, customerId, prefill, onClose, onSaved }: { date: string; customerId?: string; prefill?: Record<string, any>; onClose: () => void; onSaved: (id: string) => void }) {
  const { meta } = useMeta();
  const [customers, setCustomers] = useState<any[]>([]);
  const [detail, setDetail] = useState<any>(null);
  const [f, setF] = useState<any>({ customer_id: customerId ?? '', site_id: '', contact_id: '', title: '', scope: '', req_date: date, req_start: '07:00', hours: 8, crew_size: 1, priority: 'normal', po: '', needs: [{ type: 'vac', qty: 1 }], ...(prefill ?? {}) });
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('/api/ops/customers').then(d => setCustomers(d.customers)); }, []);
  useEffect(() => { if (f.customer_id) api(`/api/ops/customers/${f.customer_id}`).then(setDetail); else setDetail(null); }, [f.customer_id]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  async function save() {
    setBusy(true);
    try { const r = await api('/api/ops/jobs', { method: 'POST', json: { ...f, hours: Number(f.hours), crew_size: Number(f.crew_size) } }); toast(`${r.number} created.`); onSaved(r.id); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  const powered = meta?.types ?? [];
  return (
    <div className="modal-back" onClick={onClose}><div className="modal" onClick={e => e.stopPropagation()}>
      <div className="panel-h"><h2>New job</h2><button className="x" onClick={onClose}>×</button></div>
      <div className="panel-b">
        <div className="field"><label>Customer</label><select className="select" value={f.customer_id} onChange={e => setF({ ...f, customer_id: e.target.value, site_id: '', contact_id: '' })}><option value="">Choose…</option>{customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        {detail && <div className="two">
          <div className="field"><label>Site</label><select className="select" value={f.site_id} onChange={set('site_id')}><option value="">—</option>{detail.sites.map((s: any) => <option key={s.id} value={s.id}>{s.name} · {s.lsd}</option>)}</select></div>
          <div className="field"><label>Contact</label><select className="select" value={f.contact_id} onChange={set('contact_id')}><option value="">—</option>{detail.contacts.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        </div>}
        <div className="field"><label>What's the job?</label><input className="input" value={f.title} onChange={set('title')} placeholder="e.g. Battery tank clean-out" /></div>
        <div className="field"><label>Scope</label><textarea className="input" style={{ minHeight: 70 }} value={f.scope} onChange={set('scope')} placeholder="What the crew needs to know" /></div>
        <div className="two">
          <div className="field"><label>Day</label><input className="input" type="date" value={f.req_date} onChange={set('req_date')} /></div>
          <div className="two"><div className="field"><label>Start</label><input className="input" type="time" value={f.req_start} onChange={set('req_start')} /></div><div className="field"><label>Hours</label><input className="input" type="number" min={0.5} step={0.5} value={f.hours} onChange={set('hours')} /></div></div>
        </div>
        <div className="field"><label>Units needed</label>
          <div className="stack" style={{ gap: 6 }}>
            {f.needs.map((n: any, i: number) => (
              <div key={i} className="row">
                <select className="select" value={n.type} onChange={e => { const needs = [...f.needs]; needs[i] = { ...n, type: e.target.value }; setF({ ...f, needs }); }}>{powered.map(t => <option key={t.code} value={t.code}>{t.label}</option>)}</select>
                <input className="input" style={{ width: 70 }} type="number" min={1} max={10} value={n.qty} onChange={e => { const needs = [...f.needs]; needs[i] = { ...n, qty: Number(e.target.value) }; setF({ ...f, needs }); }} />
                {f.needs.length > 1 && <button className="x" style={{ margin: 0 }} onClick={() => setF({ ...f, needs: f.needs.filter((_: any, k: number) => k !== i) })}>×</button>}
              </div>
            ))}
            <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setF({ ...f, needs: [...f.needs, { type: 'pickup', qty: 1 }] })}>+ Another unit</button>
          </div>
        </div>
        <div className="two">
          <div className="field"><label>Crew per truck</label><input className="input" type="number" min={1} max={6} value={f.crew_size} onChange={set('crew_size')} /></div>
          <div className="field"><label>Priority</label><select className="select" value={f.priority} onChange={set('priority')}><option value="normal">Normal</option><option value="urgent">Urgent</option></select></div>
        </div>
        <div className="field"><label>PO / AFE</label><input className="input" value={f.po} onChange={set('po')} /></div>
      </div>
      <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" onClick={save} disabled={busy}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Saving</> : 'Create job'}</button></div>
    </div></div>
  );
}
