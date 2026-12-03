// CRM: the pipeline board, who to call (ranked from AER activity near the yards), logged sales touches,
// and the AI-written weekly sales report.
import { useEffect, useState, type ReactNode } from 'react';
import { api, fmtInt } from '../api';
import { Link, toast, Skeleton } from '../ui';
import { useMeta, can, dayLabel } from '../ops';

const STAGE: Record<string, { label: string; tone: string }> = {
  prospect: { label: 'Prospect', tone: '' }, contacted: { label: 'Contacted', tone: 'blue' }, meeting: { label: 'Meeting', tone: 'blue' },
  quoted: { label: 'Quoted', tone: 'amber' }, won: { label: 'Won', tone: 'green' }, lost: { label: 'Lost', tone: 'red' },
};
const money = (n: number | null) => n ? `$${n >= 1000 ? `${Math.round(n / 1000)}k` : fmtInt(n)}` : '—';
const pretty = (op: string) => op.toLowerCase().replace(/\b([a-z])/g, s => s.toUpperCase()).replace(/\s+(Inc|Ltd|Corp|Ulc|Limited)\.?$/i, '').trim();

export default function Crm() {
  const { meta } = useMeta();
  const [tab, setTab] = useState<'pipeline' | 'prospects' | 'activity' | 'report'>((new URLSearchParams(location.search).get('tab') as any) || 'pipeline');
  const [d, setD] = useState<any>(null);
  const [sel, setSel] = useState<any>(null);
  const load = () => api('/api/ops/crm').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  if (!meta) return null;
  if (!can(meta, 'crm')) return <div className="empty">The sales pipeline is for owners, sales and office.</div>;
  return (
    <>
      <div className="head">
        <div><h1>Sales pipeline</h1></div>
        <div className="seg">{(['pipeline', 'prospects', 'activity', 'report'] as const).map(k => <button key={k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); history.replaceState(null, '', `/sales/pipeline?tab=${k}`); }}>{{ pipeline: 'Pipeline', prospects: 'Who to call', activity: 'Activity', report: 'Weekly report' }[k]}</button>)}</div>
      </div>
      {d && <div className="kpis">
        <div className="kpi"><b>{money(d.stats.openValue)}</b><span>open pipeline · {d.stats.open} deals</span></div>
        <div className="kpi green"><b>{money(d.stats.wonValueMonth)}</b><span>won this month · {d.stats.wonMonth}</span></div>
        <div className={`kpi ${d.stats.overdue ? 'amber' : ''}`}><b>{d.stats.overdue}</b><span>follow-ups overdue</span></div>
        <div className="kpi"><b>{d.stats.touchesWeek}</b><span>sales touches · 7 days</span></div>
      </div>}
      {tab === 'pipeline' && (!d ? <Skeleton rows={8} /> : <Pipeline d={d} onOpen={setSel} reload={load} />)}
      {tab === 'prospects' && <Prospects onAdded={() => { load(); toast('Added to the pipeline.'); }} />}
      {tab === 'activity' && (!d ? <Skeleton rows={8} /> : <Activity d={d} reload={load} />)}
      {tab === 'report' && <Report />}
      {sel && <OppPanel opp={sel} onClose={() => setSel(null)} onSaved={() => { setSel(null); load(); }} />}
    </>
  );
}

function Pipeline({ d, onOpen, reload }: { d: any; onOpen: (o: any) => void; reload: () => void }) {
  const [over, setOver] = useState('');
  async function move(id: string, stage: string) {
    const lost_reason = stage === 'lost' ? prompt('Why was it lost? (price, incumbent, timing…)') ?? '' : undefined;
    try { const r = await api(`/api/ops/crm/opportunities/${id}`, { method: 'PATCH', json: { stage, ...(lost_reason != null ? { lost_reason } : {}) } }); toast(stage === 'won' ? `Won. ${r.customer_id ? 'They are now a customer you can book jobs for.' : ''}` : `Moved to ${STAGE[stage].label}.`); reload(); } catch (e: any) { toast(e.message); }
  }
  return (
    <div className="crm-board">
      {d.stages.map((s: string) => {
        const list = d.opportunities.filter((o: any) => o.stage === s);
        return (
          <div key={s} className={`crm-col ${over === s ? 'over' : ''}`} onDragOver={e => { e.preventDefault(); setOver(s); }} onDragLeave={() => setOver('')} onDrop={e => { setOver(''); const id = e.dataTransfer.getData('text/opp'); if (id) move(id, s); }}>
            <div className="crm-col-h"><span className={`pill ${STAGE[s].tone}`}>{STAGE[s].label}</span><span className="tiny mute">{list.length} · {money(list.reduce((n: number, o: any) => n + (o.value ?? 0), 0))}</span></div>
            {list.map((o: any) => (
              <div key={o.id} className="crm-card" draggable onDragStart={e => e.dataTransfer.setData('text/opp', o.id)} onClick={() => onOpen(o)}>
                <div className="row"><b className="small">{o.name}</b><span className="sp" /><span className="small">{money(o.value)}</span></div>
                {o.next_step && <div className={`tiny ${o.next_date && o.next_date < d.today ? '' : 'mute'}`} style={o.next_date && o.next_date < d.today ? { color: 'var(--amber)', fontWeight: 600 } : {}}>{o.next_date ? `${dayLabel(o.next_date, { month: 'short', day: 'numeric' })}: ` : ''}{o.next_step}</div>}
                <div className="tiny faint">{o.owner}{o.touches ? ` · ${o.touches} touch${o.touches > 1 ? 'es' : ''}` : ''}{o.customer_id ? ' · customer' : ''}</div>
                <select className="mapsel crm-move" value={o.stage} onClick={e => e.stopPropagation()} onChange={e => move(o.id, e.target.value)}>{d.stages.map((x: string) => <option key={x} value={x}>{STAGE[x].label}</option>)}</select>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Prospects({ onAdded }: { onAdded: () => void }) {
  const [p, setP] = useState<any>(null);
  const [q, setQ] = useState('');
  const load = () => api('/api/ops/crm/prospects').then(setP);
  useEffect(() => { load(); }, []);
  async function add(x: any) {
    try { await api('/api/ops/crm/opportunities', { method: 'POST', json: { operator_key: x.operator, source: 'aer', next_step: 'First call', notes: `AER activity: ${x.why}. ${x.wells.join('; ')}` } }); onAdded(); load(); } catch (e: any) { toast(e.message); }
  }
  if (!p) return <Skeleton rows={10} />;
  const list = p.list.filter((x: any) => !q || x.operator.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="sheet scroll-x">
      <div className="sheet-h"><h2>Most active operators within {p.radius} km of {p.yards.map((y: string) => y.replace(/ yard$/, '')).join(', ')}</h2><input className="input" style={{ maxWidth: 200 }} placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} /></div>
      <table className="log">
        <thead><tr><th>Operator</th><th>Why now</th><th className="n">Score</th><th>Latest</th><th>Status</th><th /></tr></thead>
        <tbody>{list.map((x: any) => (
          <tr key={x.operator}>
            <td><b>{pretty(x.operator)}</b><div className="tiny"><Link to={`/operators/${encodeURIComponent(x.operator)}`} className="mute">AER detail</Link></div></td>
            <td className="small">{x.why}{x.wells[0] && <div className="tiny mute">{x.wells[0]}</div>}</td>
            <td className="n"><b>{x.score}</b></td>
            <td className="small">{x.latest || '—'}</td>
            <td>{x.customer ? <Link to={`/customers/${x.customer.id}`}><span className="pill green">Customer</span></Link> : x.opportunity ? <span className={`pill ${STAGE[x.opportunity.stage]?.tone}`}>{STAGE[x.opportunity.stage]?.label}</span> : <span className="pill amber">Not contacted</span>}{x.lastTouch && <div className="tiny mute">last touch {x.lastTouch.slice(0, 10)}</div>}</td>
            <td className="n">{!x.customer && !x.opportunity && <button className="btn sm" onClick={() => add(x)}>Add</button>}</td>
          </tr>))}</tbody>
      </table>
      <div className="sheet-b tiny mute">Score = new licences ×3 + wells spudded ×4 + rigs working ×5 + installed facilities nearby. Source: AER ST1 and ST49 daily files (last 45 days) and the Petrinex facility list.</div>
    </div>
  );
}

function Activity({ d, reload }: { d: any; reload: () => void }) {
  const [f, setF] = useState({ opportunity_id: '', kind: 'call', summary: '', outcome: '', next_step: '', next_date: '' });
  async function save() {
    try { await api('/api/ops/crm/activities', { method: 'POST', json: f }); setF({ ...f, summary: '', outcome: '', next_step: '', next_date: '' }); toast('Logged.'); reload(); } catch (e: any) { toast(e.message); }
  }
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <div className="sheet">
        <div className="sheet-h"><h2>Log a sales touch</h2><span className="tiny mute">feeds the weekly report</span></div>
        <div className="sheet-b stack">
          <div className="two">
            <div className="field"><label>Deal</label><select className="select" value={f.opportunity_id} onChange={e => setF({ ...f, opportunity_id: e.target.value })}><option value="">Choose…</option>{d.opportunities.filter((o: any) => o.stage !== 'lost').map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>
            <div className="field"><label>Type</label><select className="select" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>{['call', 'email', 'meeting', 'visit', 'quote', 'note'].map(k => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>)}</select></div>
          </div>
          <div className="field"><label>What happened</label><textarea className="input" style={{ minHeight: 70 }} value={f.summary} onChange={e => setF({ ...f, summary: e.target.value })} placeholder="e.g. Met the production foreman at the Pembina battery; they need hydrovac in January" /></div>
          <div className="field"><label>Outcome</label><input className="input" value={f.outcome} onChange={e => setF({ ...f, outcome: e.target.value })} placeholder="e.g. Wants rates by Friday" /></div>
          <div className="two"><div className="field"><label>Next step</label><input className="input" value={f.next_step} onChange={e => setF({ ...f, next_step: e.target.value })} /></div><div className="field"><label>By</label><input className="input" type="date" value={f.next_date} onChange={e => setF({ ...f, next_date: e.target.value })} /></div></div>
          <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={save} disabled={!f.summary}>Log it</button>
        </div>
      </div>
      <div className="sheet">
        <div className="sheet-h"><h2>Last 30 days</h2></div>
        {d.activities.length === 0 ? <div className="empty small">Nothing logged yet.</div> : <ul className="timeline">{d.activities.map((a: any) => <li key={a.id}><span className="ic">{a.kind === 'call' ? '☎' : a.kind === 'meeting' ? '◉' : a.kind === 'visit' ? '⌂' : '·'}</span><div><div className="tt"><b>{a.opp ?? 'General'}</b> · {a.summary}</div>{a.outcome && <div className="tb">{a.outcome}</div>}<div className="tm">{new Date(a.at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })} · {a.by} · {a.kind}</div></div></li>)}</ul>}
      </div>
    </div>
  );
}

function md(text: string): ReactNode[] {
  return text.split('\n').map((line, i) => {
    const parts = line.split(/\*\*(.+?)\*\*/g).map((p, k) => k % 2 ? <b key={k}>{p}</b> : p);
    if (/^\s*[-•]\s/.test(line)) return <li key={i} style={{ marginLeft: 18 }}>{parts.slice(0).map(p => typeof p === 'string' ? p.replace(/^\s*[-•]\s/, '') : p)}</li>;
    return line.trim() ? <p key={i} style={{ margin: '10px 0 4px' }}>{parts}</p> : null;
  });
}

function Report() {
  const { meta, reload } = useMeta();
  const [r, setR] = useState<any>(null);
  const [busy, setBusy] = useState('');
  async function write() { setBusy('write'); try { setR(await api('/api/ops/crm/report/write', { method: 'POST' })); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  async function email() { setBusy('email'); try { const x = await api('/api/ops/crm/report/email', { method: 'POST' }); toast(`Sent to ${x.sent}.`); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  async function auto(on: boolean) { try { await api('/api/ops/settings', { method: 'PATCH', json: { weeklySales: on } }); reload(); toast(on ? 'Owners and sales get it every Monday at 7 AM.' : 'Monday report off.'); } catch (e: any) { toast(e.message); } }
  useEffect(() => { write(); }, []);
  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)', alignItems: 'start' }}>
      <div className="sheet">
        <div className="sheet-h"><h2>This week{r ? ` · ${r.numbers.from} to ${r.numbers.to}` : ''}</h2><div className="row"><button className="btn ghost sm" onClick={write} disabled={!!busy}>{busy === 'write' ? 'Writing…' : 'Rewrite'}</button><button className="btn sm" onClick={email} disabled={!!busy}>{busy === 'email' ? 'Sending…' : 'Email it to me'}</button></div></div>
        <div className="sheet-b" style={{ fontSize: 14.5, lineHeight: 1.55 }}>{!r ? <Skeleton rows={8} /> : md(r.text)}</div>
        {r && <div className="sheet-b tiny mute" style={{ borderTop: '1px solid var(--rule-2)' }}>Written by Claude Haiku 5.5 from the pipeline, sales log, jobs and AER records only (cost ${r.cost.toFixed(4)}). Numbers on the right are the source.</div>}
      </div>
      <div className="stack" style={{ gap: 14 }}>
        {can(meta, 'admin') && <div className="sheet sheet-b small"><label className="row"><input type="checkbox" checked={!!(meta as any)?.settings.weeklySales} onChange={e => auto(e.target.checked)} /><span><b>Send automatically every Monday 7 AM</b> to owners and sales (email + phone).</span></label></div>}
        {r && <div className="sheet"><div className="sheet-h"><h2>The numbers</h2></div>
          <table className="log"><tbody>
            {r.numbers.openPipeline.map((s: any) => <tr key={s.stage}><td>{STAGE[s.stage]?.label}</td><td className="n">{s.n}</td><td className="n">{money(s.v)}</td></tr>)}
            <tr><td>Jobs done</td><td className="n">{r.numbers.jobsDone?.n}</td><td className="n mute small">{r.numbers.jobsDone?.customers} customers</td></tr>
            {r.numbers.activitiesByRep.map((a: any, i: number) => <tr key={i}><td className="small">{a.by}</td><td className="n small">{a.n}</td><td className="n small mute">{a.kind}</td></tr>)}
          </tbody></table></div>}
      </div>
    </div>
  );
}

function OppPanel({ opp, onClose, onSaved }: { opp: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: opp.name, value: opp.value ?? '', owner: opp.owner, next_step: opp.next_step, next_date: opp.next_date ?? '', notes: opp.notes });
  async function save() { try { await api(`/api/ops/crm/opportunities/${opp.id}`, { method: 'PATCH', json: f }); onSaved(); } catch (e: any) { toast(e.message); } }
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel">
        <div className="panel-h"><div><div className="eyebrow">{STAGE[opp.stage]?.label} · {opp.source === 'aer' ? 'found from AER activity' : opp.source}</div><h2>{opp.name}</h2>{opp.customer_id && <Link to={`/customers/${opp.customer_id}`} className="small">Open customer</Link>}</div><button className="x" onClick={onClose}>×</button></div>
        <div className="panel-b">
          <div className="two"><div className="field"><label>Name</label><input className="input" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></div><div className="field"><label>Est. value ($)</label><input className="input" type="number" value={f.value} onChange={e => setF({ ...f, value: e.target.value })} /></div></div>
          <div className="field"><label>Owner</label><input className="input" value={f.owner} onChange={e => setF({ ...f, owner: e.target.value })} /></div>
          <div className="two"><div className="field"><label>Next step</label><input className="input" value={f.next_step} onChange={e => setF({ ...f, next_step: e.target.value })} /></div><div className="field"><label>By</label><input className="input" type="date" value={f.next_date} onChange={e => setF({ ...f, next_date: e.target.value })} /></div></div>
          <div className="field"><label>Notes</label><textarea className="input" value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></div>
          {opp.operator_key && <Link to={`/operators/${encodeURIComponent(opp.operator_key)}`} className="small">See their AER licences, spuds and facilities</Link>}
        </div>
        <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" onClick={save}>Save</button></div>
      </div>
    </>
  );
}
