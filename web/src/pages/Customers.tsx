// Customers: operators with their sites (linked to Petrinex facilities), contacts, jobs and one timeline.
import { useEffect, useState } from 'react';
import { api, fmtInt } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, typeLabel, JOB_STATUS } from '../ops';
import { Timeline, KV, SampleTag } from '../entity';
import { JobForm } from './Jobs';
import { Comments } from './Team';
import { AccountCards, HEALTH } from './Accounts';

const MSA: Record<string, { label: string; tone: string }> = { signed: { label: 'MSA signed', tone: 'green' }, pending: { label: 'MSA pending', tone: 'amber' }, none: { label: 'No MSA', tone: '' } };

export default function Customers() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ name: '', operator_key: '', msa_status: 'none' });
  const [health, setHealth] = useState<Record<string, any>>({});
  useEffect(() => { api('/api/ops/customers').then(setD); if (can(meta, 'crm')) api('/api/ops/accounts/health').then(r => setHealth(Object.fromEntries(r.accounts.map((h: any) => [h.customer_id, h])))).catch(() => {}); }, []);
  if (!meta) return null;
  async function add() {
    try { const r = await api('/api/ops/customers', { method: 'POST', json: f }); go(`/customers/${r.id}`); } catch (e: any) { toast(e.message); }
  }
  const rows = (d?.customers ?? []).filter((c: any) => !q || c.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <div className="head">
        <div><h1>Customers</h1></div>
        <div className="row wrap"><input className="input sm" style={{ width: 220 }} placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} />{can(meta, 'customers.write') && <button className="btn sm" onClick={() => setAdding(!adding)}>+ Customer</button>}</div>
      </div>
      {adding && <div className="sheet sheet-b row wrap" style={{ marginBottom: 14, gap: 8 }}>
        <input className="input" style={{ flex: 2, minWidth: 180 }} placeholder="Name, e.g. Obsidian Energy" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
        <input className="input" style={{ flex: 2, minWidth: 180 }} placeholder="AER licensee name (links market data)" value={f.operator_key} onChange={e => setF({ ...f, operator_key: e.target.value })} />
        <select className="select" style={{ flex: 1, minWidth: 130 }} value={f.msa_status} onChange={e => setF({ ...f, msa_status: e.target.value })}><option value="none">No MSA</option><option value="pending">MSA pending</option><option value="signed">MSA signed</option></select>
        <button className="btn" onClick={add} disabled={!f.name.trim()}>Add</button>
      </div>}
      <div className="sheet scroll-x">
        {!d ? <Skeleton rows={8} /> : rows.length === 0 ? <div className="empty">No customers yet.</div> : (
          <table className="log cards">
            <thead><tr><th>Customer</th><th>MSA</th>{Object.keys(health).length > 0 && <th>Health</th>}<th className="n">Sites</th><th className="n">Open jobs</th><th className="n">All jobs</th><th>Last job</th></tr></thead>
            <tbody>{rows.map((c: any) => (
              <tr key={c.id} className="click" onClick={() => go(`/customers/${c.id}`)}>
                <td><b data-peek={`customer:${c.id}`}>{c.name}</b>{c.operator_key && <div className="tiny mute">{c.operator_key}</div>}</td>
                <td><span className={`pill ${MSA[c.msa_status]?.tone}`}>{MSA[c.msa_status]?.label}</span></td>
                {Object.keys(health).length > 0 && <td>{health[c.id] ? <><span className={`pill ${HEALTH[health[c.id].status][1]}`}>{HEALTH[health[c.id].status][0]}</span>{health[c.id].reasons[0] && <div className="tiny mute">{health[c.id].reasons[0]}</div>}</> : null}</td>}
                <td className="n">{c.sites}</td><td className="n">{c.open_jobs}</td><td className="n">{c.jobs}</td><td className="small">{c.last_job ?? '—'}</td>
              </tr>))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}

export function CustomerPage({ id }: { id: string }) {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [newJob, setNewJob] = useState(false);
  const [site, setSite] = useState({ facility_id: '', name: '', lsd: '' });
  const load = () => api(`/api/ops/customers/${id}`).then(setD).catch(e => setErr(e.message));
  useEffect(() => { load(); }, [id]);
  if (err) return <div className="empty"><h1>{err}</h1><Link to="/customers">Back to customers</Link></div>;
  if (!d || !meta) return <Skeleton rows={8} />;
  const c = d.customer, write = can(meta, 'customers.write');
  const open = d.jobs.filter((j: any) => !['complete', 'ticketed', 'invoiced', 'cancelled'].includes(j.status));
  async function addSite() { try { await api(`/api/ops/customers/${c.id}/sites`, { method: 'POST', json: site }); setSite({ facility_id: '', name: '', lsd: '' }); toast('Site added.'); load(); } catch (e: any) { toast(e.message); } }
  return (
    <>
      <div className="ent-head">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="crumb"><Link to="/customers">Customers</Link></div>
          <div className="row wrap"><h1>{c.name}</h1><span className={`pill ${MSA[c.msa_status]?.tone}`}>{MSA[c.msa_status]?.label}</span><SampleTag on={c.sample} /></div>
          <div className="mute small" style={{ marginTop: 4 }}>{open.length} open job{open.length === 1 ? '' : 's'} · {d.jobs.length} total · {d.sites.length} sites{c.rate_note ? ` · ${c.rate_note}` : ''}</div>
        </div>
        <div className="row wrap noprint">
          {c.operator_key && <Link to={`/operators/${encodeURIComponent(c.operator_key)}`} className="btn ghost sm">AER activity</Link>}
          {can(meta, 'quotes') && <button className="btn ghost sm" onClick={async () => { try { const r = await api('/api/ops/quotes', { method: 'POST', json: { customer_id: c.id, title: 'New quote' } }); go(`/quotes/${r.id}`); } catch (e: any) { toast(e.message); } }}>+ Quote</button>}
          {can(meta, 'jobs.write') && <button className="btn sm" onClick={() => setNewJob(true)}>+ Job</button>}
        </div>
      </div>
      <div className="ent-grid account-first">
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Jobs</h2><span className="tiny mute">latest first</span></div>
            {d.jobs.length === 0 ? <div className="empty small">No jobs yet.</div> : (
              <div className="scroll-x" style={{ maxHeight: 360, overflowY: 'auto' }}><table className="log"><tbody>{d.jobs.slice(0, 40).map((j: any) => (
                <tr key={j.id} className="click" onClick={() => go(`/jobs/${j.id}`)}>
                  <td style={{ width: 110 }}><b className="mono">{j.number}</b><div className="tiny mute">{j.req_date}</div></td>
                  <td>{j.title}<div className="tiny mute">{j.lsd ?? ''}{j.units ? ` · ${j.units}` : ''}</div></td>
                  <td className="small">{JSON.parse(j.needs || '[]').map((n: any) => typeLabel(meta.types, n.type)).join(', ')}</td>
                  <td className="n"><span className={`pill ${JOB_STATUS[j.status]?.tone ?? ''}`}>{JOB_STATUS[j.status]?.label}</span></td>
                </tr>))}</tbody></table></div>
            )}
          </div>
          <Comments entity="customer" id={c.id} />
          <Timeline events={d.timeline} entity="customer" id={c.id} onAdded={load} title="Everything with this customer" />
        </div>
        <div className="stack" style={{ gap: 14 }}>
          {d.market && <div className="grid g3" style={{ gap: 8 }}>
            <div className="sheet stat" style={{ padding: '10px 12px' }}><div className="eyebrow">Licences</div><div className="v" style={{ fontSize: 22 }}>{fmtInt(d.market.licences)}</div><div className="d">AER ST1 loaded</div></div>
            <div className="sheet stat" style={{ padding: '10px 12px' }}><div className="eyebrow">Spuds</div><div className="v" style={{ fontSize: 22 }}>{fmtInt(d.market.spuds)}</div><div className="d">AER ST49</div></div>
            <div className="sheet stat" style={{ padding: '10px 12px' }}><div className="eyebrow">Facilities</div><div className="v" style={{ fontSize: 22 }}>{fmtInt(d.market.facilities)}</div><div className="d">Petrinex</div></div>
          </div>}
          <div className="sheet">
            <div className="sheet-h"><h2>Sites</h2><span className="tiny mute">{d.sites.length}</span></div>
            <table className="log"><tbody>{d.sites.map((s: any) => (
              <tr key={s.id}><td><b className="small">{s.name}</b><div className="tiny mono mute">{s.lsd}{s.facility_id ? ` · ${s.facility_id}` : ''}</div></td><td className="n">{s.lat != null && <a className="small" href={`https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}`} target="_blank" rel="noreferrer">Map</a>}</td></tr>))}</tbody></table>
            {write && <div className="sheet-b row wrap" style={{ gap: 6, borderTop: '1px solid var(--rule-2)' }}>
              <input className="input" style={{ flex: 1, minWidth: 140 }} placeholder="Petrinex facility ID" value={site.facility_id} onChange={e => setSite({ ...site, facility_id: e.target.value })} />
              <input className="input" style={{ flex: 1, minWidth: 120 }} placeholder="or name + LSD" value={site.name} onChange={e => setSite({ ...site, name: e.target.value })} />
              <button className="btn sm" onClick={addSite} disabled={!site.facility_id && !site.name}>Add site</button>
              <div className="tiny mute" style={{ width: '100%' }}>A facility ID (e.g. ABBT0012345) fills in the name, LSD and GPS from Petrinex.</div>
            </div>}
          </div>
          <AccountCards customerId={c.id} contacts={d.contacts} sites={d.sites} onChange={load} />
          <div className="sheet"><div className="sheet-h"><h2>Account</h2></div><KV rows={[['AER name', c.operator_key || null], ['Rates', c.rate_note || null], ['Billing email', c.billing_email || null], ['Notes', c.notes ? <span className="small">{c.notes}</span> : null]]} /></div>
        </div>
      </div>
      {newJob && <JobForm date={meta.today} customerId={c.id} onClose={() => setNewJob(false)} onSaved={(jid) => { setNewJob(false); go(`/jobs/${jid}`); }} />}
    </>
  );
}
