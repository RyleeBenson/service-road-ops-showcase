// The customer portal: what an operator's foreman sees when they sign in. Only their own jobs, sites and tickets.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { toast, Skeleton } from '../ui';
import { PortalTickets } from './Tickets';
import { PortalSafety } from './Safety';
import { PortalQuotes } from './Quotes';
import { PortalReports } from './Field';
import { Comments } from './Team';
import { Feeds } from './Calendar';
import { useMeta, dayLabel, hm, typeLabel, JOB_STATUS, addDays } from '../ops';

const STEPS = ['requested', 'scheduled', 'dispatched', 'on_site', 'complete', 'ticketed'];

export default function Portal() {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [asking, setAsking] = useState(false);
  const [cal, setCal] = useState(false);
  const load = () => api('/api/ops/portal').then(setD).catch(e => setErr(e.message));
  useEffect(() => { load(); }, []);
  if (err) return <div className="empty"><h1>{err}</h1></div>;
  if (!d || !meta) return <Skeleton rows={8} />;
  return (
    <>
      <div className="head">
        <div><div className="eyebrow">Customer portal</div><h1 style={{ marginTop: 6 }}>{d.customer.name}</h1><p>Your work with {meta.company.name}: what's booked, who's coming, and every ticket.</p></div>
        <div className="row"><button className="btn ghost" onClick={() => setCal(true)}>Add to calendar</button><button className="btn" onClick={() => setAsking(true)}>Request work</button></div>
      </div>
      <div className="grid g4" style={{ marginBottom: 14 }}>
        <div className="sheet stat"><div className="eyebrow">Upcoming</div><div className="v">{d.upcoming.length}</div><div className="d">jobs booked or requested</div></div>
        <div className="sheet stat"><div className="eyebrow">This week</div><div className="v">{d.upcoming.filter((j: any) => j.req_date <= addDays(d.today, 6)).length}</div><div className="d">in the next 7 days</div></div>
        <div className="sheet stat"><div className="eyebrow">Completed</div><div className="v">{d.past.filter((j: any) => ['complete', 'ticketed', 'invoiced'].includes(j.status)).length}</div><div className="d">recent jobs</div></div>
        <div className="sheet stat"><div className="eyebrow">Sites</div><div className="v">{d.sites.length}</div><div className="d">on file</div></div>
      </div>
      <div className="grid g2" style={{ alignItems: 'start' }}>
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Coming up</h2></div>
            {d.upcoming.length === 0 ? <div className="empty small">Nothing booked. Use <b>Request work</b> to book a crew.</div> : d.upcoming.map((j: any) => <PortalJob key={j.id} j={j} types={meta.types} today={d.today} />)}
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Recent work</h2></div>
            {d.past.slice(0, 15).map((j: any) => <PortalJob key={j.id} j={j} types={meta.types} today={d.today} compact />)}
          </div>
        </div>
        <div className="stack" style={{ gap: 14 }}>
          <PortalQuotes />
          <PortalTickets />
          <PortalReports />
          <PortalSafety />
          <div className="sheet">
            <div className="sheet-h"><h2>Activity</h2></div>
            <ul className="timeline">{d.activity.slice(0, 25).map((e: any) => <li key={e.id}><span className={`ic ${e.kind}`}>{e.kind === 'booked' ? '▸' : e.kind === 'status' ? '●' : '+'}</span><div><div className="tt">{e.title}</div>{e.body && <div className="tb">{e.body}</div>}<div className="tm">{new Date(e.at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div></div></li>)}</ul>
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Your sites</h2></div>
            <table className="log"><tbody>{d.sites.map((s: any) => <tr key={s.id}><td><b className="small">{s.name}</b><div className="tiny mono mute">{s.lsd}</div></td></tr>)}</tbody></table>
          </div>
        </div>
      </div>
      {asking && <RequestForm sites={d.sites} onClose={() => setAsking(false)} onDone={() => { setAsking(false); load(); }} />}
      {cal && <Feeds onClose={() => setCal(false)} kind="me" />}
    </>
  );
}

function PortalJob({ j, types, today, compact }: { j: any; types: any[]; today: string; compact?: boolean }) {
  const step = STEPS.indexOf(j.status);
  const [talk, setTalk] = useState(false);
  return (
    <div style={{ padding: '12px 16px', borderTop: '1px solid var(--rule-2)' }}>
      <div className="row"><b className="mono small">{j.number}</b><span className={`pill ${JOB_STATUS[j.status]?.tone ?? ''}`}>{JOB_STATUS[j.status]?.label}</span>{j.priority === 'urgent' && <span className="pill red">Urgent</span>}<span className="sp" /><span className="small mute">{j.req_date === today ? 'Today' : dayLabel(j.req_date, { weekday: 'short', month: 'short', day: 'numeric' })} · {j.req_start}</span></div>
      <div style={{ marginTop: 3 }}>{j.title}</div>
      <div className="tiny mono mute">{j.lsd}{j.site_name ? ` · ${j.site_name}` : ''}{j.po ? ` · ${j.po}` : ''}</div>
      {!compact && <>
        {j.units.length > 0 ? <div className="small" style={{ marginTop: 6 }}>{j.units.map((u: any, i: number) => <div key={i}>{typeLabel(types, u.type)} <b className="mono">{u.unit_no}</b> · {hm(u.start_at)}–{hm(u.end_at)}{u.crew ? ` · ${u.crew}` : ''}</div>)}</div>
          : <div className="small mute" style={{ marginTop: 6 }}>Waiting for dispatch to assign a unit.</div>}
        {step >= 0 && <div className="stackbar" style={{ marginTop: 8 }}>{STEPS.map((s, i) => <i key={s} style={{ width: `${100 / STEPS.length}%`, background: i <= step ? 'var(--ink)' : 'transparent', borderRight: '2px solid var(--sheet)' }} />)}</div>}
        <button className="linkbtn small" style={{ marginTop: 6 }} onClick={() => setTalk(!talk)}>{talk ? 'Hide messages' : 'Messages with the crew'}</button>
        {talk && <div style={{ marginTop: 8 }}><Comments entity="job" id={j.id} title="Messages" /></div>}
      </>}
    </div>
  );
}

function RequestForm({ sites, onClose, onDone }: { sites: any[]; onClose: () => void; onDone: () => void }) {
  const { meta } = useMeta();
  const [f, setF] = useState<any>({ site_id: sites[0]?.id ?? '', title: '', scope: '', req_date: addDays(meta!.today, 1), req_start: '07:00', priority: 'normal', po: '', type: 'vac' });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  async function send() {
    setBusy(true);
    try { const r = await api('/api/ops/portal/request', { method: 'POST', json: { ...f, needs: [{ type: f.type, qty: 1 }] } }); toast(`${r.number} sent to dispatch. You'll see it here when it's booked.`); onDone(); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="modal-back" onClick={onClose}><div className="modal" onClick={e => e.stopPropagation()}>
      <div className="panel-h"><h2>Request work</h2><button className="x" onClick={onClose}>×</button></div>
      <div className="panel-b">
        <div className="field"><label>Site</label><select className="select" value={f.site_id} onChange={set('site_id')}><option value="">Not listed (describe below)</option>{sites.map(s => <option key={s.id} value={s.id}>{s.name} · {s.lsd}</option>)}</select></div>
        <div className="field"><label>What do you need?</label><input className="input" value={f.title} onChange={set('title')} placeholder="e.g. Tank clean-out at the battery" /></div>
        <div className="field"><label>Equipment</label><select className="select" value={f.type} onChange={set('type')}>{meta!.types.filter(t => t.powered && t.code !== 'pickup').map(t => <option key={t.code} value={t.code}>{t.label}</option>)}</select></div>
        <div className="field"><label>Details</label><textarea className="input" style={{ minHeight: 70 }} value={f.scope} onChange={set('scope')} placeholder="Volumes, hazards, access, who to call on site" /></div>
        <div className="two"><div className="field"><label>Day</label><input className="input" type="date" value={f.req_date} onChange={set('req_date')} /></div><div className="field"><label>Start</label><input className="input" type="time" value={f.req_start} onChange={set('req_start')} /></div></div>
        <div className="two"><div className="field"><label>Priority</label><select className="select" value={f.priority} onChange={set('priority')}><option value="normal">Normal</option><option value="urgent">Urgent (spill, emergency)</option></select></div><div className="field"><label>PO / AFE</label><input className="input" value={f.po} onChange={set('po')} /></div></div>
        <div className="tiny mute">Dispatch confirms the crew and time. For emergencies, also phone the office.</div>
      </div>
      <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" onClick={send} disabled={busy || !f.title}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Sending</> : 'Send request'}</button></div>
    </div></div>
  );
}
