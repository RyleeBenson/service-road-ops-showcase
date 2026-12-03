// People: the crew list with licences and ticket expiries, and each person's page.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, dayLabel, hm, daysFrom } from '../ops';
import { Timeline, KV, Expiry, SampleTag } from '../entity';
import { Comments } from './Team';

const STD_TICKETS = ['H2S Alive', 'Standard First Aid', 'TDG', 'WHMIS', 'Ground Disturbance 201'];

export default function People() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [q, setQ] = useState('');
  const [yard, setYard] = useState('');
  const [adding, setAdding] = useState(false);
  useEffect(() => { api('/api/ops/people').then(setD); }, []);
  if (!meta) return null;
  const today = meta.today, warn = meta.settings.expiryWarnDays;
  const rows = (d?.people ?? []).filter((p: any) => (!yard || p.yard_id === yard) && (!q || `${p.name} ${p.position} ${p.phone}`.toLowerCase().includes(q.toLowerCase())));
  const expiring = (d?.people ?? []).flatMap((p: any) => p.certs.filter((c: any) => c.expires && daysFrom(today, c.expires) <= warn).map((c: any) => ({ p, c }))).sort((a: any, b: any) => a.c.expires.localeCompare(b.c.expires));
  const ticketCols = STD_TICKETS.filter(t => (d?.people ?? []).some((p: any) => p.certs.some((c: any) => c.name === t)));
  return (
    <>
      <div className="head">
        <div><h1>People</h1></div>
        <div className="row wrap">
          {can(meta, 'import') && <Link to="/import?kind=people" className="btn ghost sm">Import crew</Link>}
          {can(meta, 'people.write') && <button className="btn sm" onClick={() => setAdding(true)}>+ Person</button>}
        </div>
      </div>
      {expiring.length > 0 && (
        <div className="sheet" style={{ marginBottom: 14 }}>
          <div className="sheet-h"><h2>Tickets expired or expiring</h2><span className="tiny mute">{expiring.length}</span></div>
          <table className="log"><tbody>{expiring.slice(0, 8).map(({ p, c }: any) => (
            <tr key={c.id} className="click" onClick={() => go(`/people/${p.id}`)}><td><b>{p.name}</b> <span className="tiny mute">{p.position}</span></td><td>{c.name}</td><td className="n"><Expiry date={c.expires} today={today} warnDays={warn} /></td></tr>))}</tbody></table>
        </div>
      )}
      <div className="filters">
        {meta.yards.length > 1 && <select className="select sm" style={{ width: 'auto' }} value={yard} onChange={e => setYard(e.target.value)}><option value="">All yards</option>{meta.yards.map(y => <option key={y.id} value={y.id}>{y.name}</option>)}</select>}
        <span className="sp" />
        <input className="input sm" style={{ maxWidth: 240 }} placeholder="Search name, position…" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      <div className="sheet scroll-x">
        {!d ? <Skeleton rows={10} /> : (
          <table className="log dense">
            <thead><tr><th>Name</th><th>Last worked</th><th>Yard</th><th>Licence</th>{ticketCols.map(t => <th key={t}>{t.replace('Standard First Aid', 'First Aid').replace('Ground Disturbance 201', 'GD 201')}</th>)}<th>Status</th></tr></thead>
            <tbody>{rows.map((p: any) => (
              <tr key={p.id} className="click" onClick={() => go(`/people/${p.id}`)}>
                <td><b data-peek={`person:${p.id}`}>{p.name}</b><div className="tiny mute">{p.position}{p.phone ? ` · ${p.phone}` : ''}</div></td>
                <td className="small">{p.working_now ? <span className="pill green">On {p.working_now.unit} now</span> : p.last_worked ? <>{new Date(p.last_worked.end + ':00Z').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}<div className="tiny mute">{p.last_worked.unit} · ended {p.last_worked.end.slice(11)}</div></> : <span className="faint">—</span>}</td>
                <td className="small">{p.yard?.replace(/ yard$/, '') ?? '—'}</td>
                <td className="small">{p.licence_class ? `Class ${p.licence_class}${p.air_brake ? ' + Q' : ''}` : <span className="faint">—</span>}</td>
                {ticketCols.map(t => { const c = p.certs.find((x: any) => x.name === t); return <td key={t} className="small">{c ? <Expiry date={c.expires} today={today} warnDays={warn} /> : <span className="faint">—</span>}</td>; })}
                <td>{p.off.find((o: any) => o.start_date <= today && o.end_date >= today) ? <span className="pill blue">Off today</span> : p.status !== 'active' ? <span className="pill">{p.status}</span> : <span className="pill green">Active</span>}</td>
              </tr>))}</tbody>
          </table>
        )}
      </div>
      {adding && <PersonForm onClose={() => setAdding(false)} onSaved={id => { setAdding(false); go(`/people/${id}`); }} />}
    </>
  );
}

export function PersonPage({ id }: { id: string }) {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [edit, setEdit] = useState(false);
  const [cert, setCert] = useState({ name: 'H2S Alive', expires: '' });
  const [off, setOff] = useState({ start_date: '', end_date: '', reason: '' });
  const load = () => api(`/api/ops/people/${id}`).then(setD).catch(e => setErr(e.message));
  useEffect(() => { load(); }, [id]);
  if (err) return <div className="empty"><h1>{err}</h1><Link to="/people">Back to people</Link></div>;
  if (!d || !meta) return <Skeleton rows={8} />;
  const p = d.person, today = meta.today, write = can(meta, 'people.write');
  const offNow = d.off.find((o: any) => o.start_date <= today && o.end_date >= today);
  async function addCert() {
    try { await api(`/api/ops/people/${p.id}/certs`, { method: 'POST', json: cert }); setCert({ name: 'H2S Alive', expires: '' }); toast('Ticket added.'); load(); } catch (e: any) { toast(e.message); }
  }
  async function delCert(cid: string) { if (!confirm('Remove this ticket?')) return; await api(`/api/ops/certs/${cid}`, { method: 'DELETE' }); load(); }
  async function addOff() {
    try { const r = await api(`/api/ops/people/${p.id}/time-off`, { method: 'POST', json: off }); setOff({ start_date: '', end_date: '', reason: '' }); toast(r.stillBooked.length ? `Saved. Still booked on ${r.stillBooked.length} job(s): reassign on the board.` : 'Time off saved.'); load(); } catch (e: any) { toast(e.message); }
  }
  async function delOff(oid: string) { await api(`/api/ops/time-off/${oid}`, { method: 'DELETE' }); load(); }
  return (
    <>
      <div className="ent-head">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="crumb"><Link to="/people">People</Link> / {p.yard ?? 'No yard'}</div>
          <div className="row wrap"><h1>{p.name}</h1>{offNow ? <span className="pill blue">Off · {offNow.reason || 'time off'}</span> : <span className={`pill ${p.status === 'active' ? 'green' : ''}`}>{p.status === 'active' ? 'Active' : p.status}</span>}<SampleTag on={p.sample} /></div>
          <div className="mute" style={{ marginTop: 4 }}>{p.position || 'No position'} · {p.licence_class ? `Class ${p.licence_class}${p.air_brake ? ' with air brake' : ''}` : 'No licence on file'}{p.phone && <> · <a href={`tel:${p.phone}`}>{p.phone}</a></>}</div>
        </div>
        <div className="row wrap noprint">
          <Link to={`/sheets/${today}?p=${p.id}`} className="btn ghost sm">Today's sheet</Link>
          {write && <button className="btn ghost sm" onClick={() => setEdit(true)}>Edit</button>}
        </div>
      </div>
      <div className="ent-grid">
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Coming up</h2><span className="tiny mute">{d.hours7} h worked in the last 7 days</span></div>
            {d.upcoming.length === 0 ? <div className="empty small">Not booked on anything.</div> : (
              <table className="log"><tbody>{d.upcoming.map((b: any) => (
                <tr key={b.id + b.role} className={b.job_id ? 'click' : ''} onClick={() => b.job_id && go(`/jobs/${b.job_id}`)}>
                  <td style={{ width: 150 }}><b>{dayLabel(b.start_at.slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric' })}</b><div className="tiny mute">{hm(b.start_at)}–{hm(b.end_at)}</div></td>
                  <td>{b.number} · {b.customer}<div className="tiny mute">{b.unit_no} · {b.role}{b.lsd ? ` · ${b.lsd}` : ''}</div></td>
                </tr>))}</tbody></table>
            )}
          </div>
          {(!['sales', 'field', 'customer'].includes(meta?.role ?? '') || p.id === meta?.personId) && <Comments entity="person" id={p.id} title="Notes" />}
          <Timeline events={d.timeline} entity="person" id={p.id} onAdded={load} />
        </div>
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Can operate</h2><span className="tiny mute">as of today</span></div>
            {d.qualifies.map((q: any) => (
              <div key={q.type} className="qual"><span style={{ color: q.ok ? 'var(--green)' : 'var(--red)', fontWeight: 800, width: 14 }}>{q.ok ? '✓' : '✕'}</span><div style={{ flex: 1 }}><b>{q.label}</b>{!q.ok && <div className="tiny mute">{q.blocks.join('; ')}</div>}{q.ok && q.warns.length > 0 && <div className="tiny" style={{ color: 'var(--amber)' }}>{q.warns.join('; ')}</div>}</div></div>
            ))}
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Tickets</h2><span className="tiny mute">{d.certs.length}</span></div>
            <table className="log"><tbody>{d.certs.map((c: any) => (
              <tr key={c.id}><td>{c.name}</td><td className="n"><Expiry date={c.expires} today={today} warnDays={meta.settings.expiryWarnDays} /></td>{write && <td className="n" style={{ width: 30 }}><button className="x" style={{ fontSize: 16, margin: 0 }} onClick={() => delCert(c.id)} aria-label="Remove">×</button></td>}</tr>))}</tbody></table>
            {write && <div className="sheet-b row wrap" style={{ gap: 6, borderTop: '1px solid var(--rule-2)' }}>
              <input className="input" style={{ flex: 2, minWidth: 140 }} list="tickets" value={cert.name} onChange={e => setCert({ ...cert, name: e.target.value })} />
              <datalist id="tickets">{[...STD_TICKETS, 'Confined Space', 'Fall Protection', 'Rigging & Signalling', 'CSO', 'PST'].map(t => <option key={t} value={t} />)}</datalist>
              <input className="input" style={{ flex: 1, minWidth: 130 }} type="date" value={cert.expires} onChange={e => setCert({ ...cert, expires: e.target.value })} title="Expiry" />
              <button className="btn sm" onClick={addCert}>Add</button>
            </div>}
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Time off</h2></div>
            {d.off.length === 0 ? <div className="sheet-b small mute">None booked.</div> : <table className="log"><tbody>{d.off.map((o: any) => <tr key={o.id}><td className="small">{o.start_date === o.end_date ? o.start_date : `${o.start_date} → ${o.end_date}`}</td><td className="small mute">{o.reason}</td>{write && <td className="n"><button className="x" style={{ fontSize: 16, margin: 0 }} onClick={() => delOff(o.id)}>×</button></td>}</tr>)}</tbody></table>}
            {write && <div className="sheet-b row wrap" style={{ gap: 6, borderTop: '1px solid var(--rule-2)' }}>
              <input className="input" style={{ flex: 1, minWidth: 130 }} type="date" value={off.start_date} onChange={e => setOff({ ...off, start_date: e.target.value })} title="First day" />
              <input className="input" style={{ flex: 1, minWidth: 130 }} type="date" value={off.end_date} onChange={e => setOff({ ...off, end_date: e.target.value })} title="Last day" />
              <input className="input" style={{ flex: 2, minWidth: 140 }} placeholder="Reason" value={off.reason} onChange={e => setOff({ ...off, reason: e.target.value })} />
              <button className="btn sm" onClick={addOff} disabled={!off.start_date}>Add</button>
            </div>}
          </div>
          <div className="sheet"><div className="sheet-h"><h2>Details</h2></div>
            <KV rows={[['Position', p.position], ['Yard', p.yard], ['Phone', p.phone ? <a href={`tel:${p.phone}`}>{p.phone}</a> : null], ['Email', p.email], ['Licence', p.licence_class ? `Class ${p.licence_class}${p.air_brake ? ' + air brake (Q)' : ''}` : null], ['Licence expiry', <Expiry date={p.licence_expiry} today={today} />], ['On call', p.on_call || null], ['Notes', p.notes || null]]} />
          </div>
        </div>
      </div>
      {edit && <PersonForm person={p} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); load(); }} />}
    </>
  );
}

function PersonForm({ person, onClose, onSaved }: { person?: any; onClose: () => void; onSaved: (id: string) => void }) {
  const { meta } = useMeta();
  const [f, setF] = useState<any>(person ?? { name: '', position: '', yard_id: meta?.yards[0]?.id ?? '', licence_class: 5, air_brake: 0 });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? (e.target.checked ? 1 : 0) : e.target.value });
  async function save() {
    setBusy(true);
    try {
      const body = Object.fromEntries(['name', 'position', 'yard_id', 'phone', 'email', 'licence_class', 'air_brake', 'licence_expiry', 'status', 'on_call', 'notes'].filter(k => k in f).map(k => [k, f[k]]));
      if (person) { await api(`/api/ops/people/${person.id}`, { method: 'PATCH', json: body }); onSaved(person.id); }
      else { const r = await api('/api/ops/people', { method: 'POST', json: body }); onSaved(r.id); }
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  const F = (k: string, label: string, type = 'text') => <div className="field"><label>{label}</label><input className="input" type={type} value={f[k] ?? ''} onChange={set(k)} /></div>;
  return (
    <div className="modal-back" onClick={onClose}><div className="modal" onClick={e => e.stopPropagation()}>
      <div className="panel-h"><h2>{person ? `Edit ${person.name}` : 'Add a person'}</h2><button className="x" onClick={onClose}>×</button></div>
      <div className="panel-b">
        <div className="two">{F('name', 'Name')}{F('position', 'Position')}</div>
        <div className="two"><div className="field"><label>Yard</label><select className="select" value={f.yard_id ?? ''} onChange={set('yard_id')}><option value="">—</option>{meta?.yards.map(y => <option key={y.id} value={y.id}>{y.name}</option>)}</select></div>{F('phone', 'Phone', 'tel')}</div>
        <div className="two"><div className="field"><label>Licence class</label><select className="select" value={f.licence_class ?? ''} onChange={set('licence_class')}><option value="">None</option>{[1, 2, 3, 4, 5, 6, 7].map(n => <option key={n} value={n}>Class {n}</option>)}</select></div>{F('licence_expiry', 'Licence expiry', 'date')}</div>
        <label className="row small"><input type="checkbox" checked={!!f.air_brake} onChange={set('air_brake')} /> Air brake (Q) endorsement</label>
        <div className="two">{F('email', 'Email', 'email')}{person && <div className="field"><label>Status</label><select className="select" value={f.status} onChange={set('status')}><option value="active">Active</option><option value="leave">On leave</option><option value="inactive">No longer with us</option></select></div>}</div>
        {F('on_call', 'On-call rota')}
      </div>
      <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" onClick={save} disabled={busy}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Saving</> : 'Save'}</button></div>
    </div></div>
  );
}
