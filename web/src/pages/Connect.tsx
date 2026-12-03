// Connections, Inbox and Spend: the plug-in layer. Every outside system plugs into the same pipeline:
// live once connected, from an uploaded file, or on demo data until the company connects its own.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, dayLabel } from '../ops';
import { JobForm } from './Jobs';

const KIND: Record<string, { label: string; d: string }> = {
  email: { label: 'Company email', d: 'The AI reads incoming mail, sorts it, and files it against customers and jobs.' },
  cards: { label: 'Fuel and company cards', d: 'Every charge is matched to the employee, the truck and the job, and anything odd is flagged.' },
  accounting: { label: 'Accounting', d: 'Real revenue, invoices and receivables.' },
  telematics: { label: 'Truck GPS and engine data', d: 'Where trucks are, real km and engine hours.' },
  field: { label: 'Field tickets', d: 'Tickets and hours from the field system.' },
};
const STATUS: Record<string, [string, string]> = { off: ['Not connected', ''], demo: ['Demo data', 'amber'], connected: ['Connected', 'green'], error: ['Needs attention', 'red'] };

export function Connections() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const load = () => api('/api/ops/connect').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  if (!meta) return null;
  if (!can(meta, 'connect')) return <div className="empty">Connections are managed by owners and office.</div>;
  async function demo(p: any) { setBusy(p.id); try { const r = await api(`/api/ops/connect/${p.id}/demo`, { method: 'POST' }); toast(p.kind === 'email' ? `${r.sorted} demo emails sorted by the AI.` : `${r.added} demo charges matched, ${r.flagged} flagged.`); load(); go(p.kind === 'email' ? '/inbox' : '/spend'); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  async function off(p: any) { if (!confirm(`Turn off ${p.name}? Demo data from it is removed.`)) return; await api(`/api/ops/connect/${p.id}`, { method: 'DELETE' }); load(); }
  async function upload(p: any, f: File) { setBusy(p.id); try { const r = await api(`/api/ops/connect/${p.id}/upload`, { method: 'POST', body: await f.text(), headers: { 'content-type': 'text/csv' } }); toast(`${r.added} charges imported, ${r.flagged} flagged${r.skipped ? `, ${r.skipped} rows skipped` : ''}.`); load(); go('/spend'); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  async function request(p: any) { await api(`/api/ops/connect/${p.id}/request`, { method: 'POST' }); toast('Noted. Service Road will send the approval link.'); load(); }
  const kinds = ['email', 'cards', 'accounting', 'telematics', 'field'];
  return (
    <>
      <div className="head"><div><h1>Connections</h1><p>Plug in what the company already uses. Everything is read-only.</p></div><Link to="/import" className="btn ghost sm">Import fleet or crew list</Link></div>
      {!d ? <Skeleton rows={10} /> : kinds.map(k => (
        <div key={k} className="sheet" style={{ marginBottom: 14 }}>
          <div className="sheet-h"><div><h2>{KIND[k].label}</h2><div className="tiny mute">{KIND[k].d}</div></div>{k === 'email' && <Link to="/inbox" className="small mute">Inbox</Link>}{k === 'cards' && <Link to="/spend" className="small mute">Spend</Link>}</div>
          <div className="conn-grid">
            {d.providers.filter((p: any) => p.kind === k).map((p: any) => {
              const [label, tone] = STATUS[p.status] ?? STATUS.off;
              return (
                <div key={p.id} className={`conn ${p.status}`}>
                  <div className="row"><b>{p.name}</b><span className="sp" /><span className={`pill ${tone}`}>{label}</span></div>
                  <div className="small mute">{p.blurb}</div>
                  <div className="tiny"><b>Unlocks:</b> {p.unlocks}</div>
                  {p.note && <div className="tiny" style={{ color: 'var(--blue)' }}>{p.note}</div>}
                  <details className="tiny mute"><summary>How it connects</summary><ul style={{ margin: '4px 0 0', paddingLeft: 16 }}>{p.setup.map((s: string) => <li key={s}>{s}</li>)}</ul></details>
                  <div className="row wrap" style={{ gap: 6, marginTop: 'auto' }}>
                    {p.how === 'file' && p.live && k === 'cards' && <label className="btn sm">{busy === p.id ? 'Importing…' : 'Upload statement'}<input type="file" accept=".csv,text/csv" hidden onChange={e => e.target.files?.[0] && upload(p, e.target.files[0])} /></label>}
                    {p.id === 'fieldcap' && <Link to="/settings" className="btn sm">Upload export</Link>}
                    {(p.how === 'oauth' || p.how === 'api_key' || p.how === 'forward') && <button className="btn sm ghost" onClick={() => request(p)}>{p.how === 'oauth' ? 'Request connection' : p.how === 'forward' ? 'Get forwarding address' : 'Add API key'}</button>}
                    {p.demo && p.status !== 'demo' && <button className="btn sm ghost" disabled={!!busy} onClick={() => demo(p)}>{busy === p.id ? 'Loading…' : 'Try with demo data'}</button>}
                    {p.status !== 'off' && <button className="btn sm ghost" onClick={() => off(p)}>Turn off</button>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
      <p className="tiny faint">All connections are read-only. Nothing is ever sent, paid or changed in the other system. Email and card data stay in Pilot Field Co' own database in Canada.</p>
    </>
  );
}

const CAT: Record<string, [string, string]> = { request: ['Work request', 'blue'], complaint: ['Complaint', 'red'], invoice: ['Invoice', ''], quote: ['Quote request', 'green'], ticket: ['Ticket / paperwork', ''], schedule: ['Schedule change', 'amber'], safety: ['Safety', 'red'], other: ['Other', ''] };
export function Inbox() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [f, setF] = useState('open');
  const [sel, setSel] = useState<any>(null);
  const [jobFrom, setJobFrom] = useState<any>(null);
  const [rules, setRules] = useState(false);
  const load = () => api('/api/ops/connect/inbox').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  if (!meta) return null;
  const list = (d?.messages ?? []).filter((m: any) => f === 'all' ? true : f === 'open' ? m.state !== 'done' : f === 'urgent' ? m.urgency === 'urgent' && m.state !== 'done' : f === 'reply' ? m.needs_reply && m.state !== 'done' : m.category === f);
  async function done(m: any) { await api(`/api/ops/connect/inbox/${m.id}`, { method: 'PATCH', json: { state: m.state === 'done' ? 'new' : 'done' } }); setSel(null); load(); }
  return (
    <>
      <div className="head"><div><h1>Inbox</h1></div><div className="row"><button className="btn ghost sm" onClick={() => setRules(true)}>Forwarding rules</button><Link to="/connections" className="btn ghost sm">Connections</Link></div></div>
      {rules && <RulesPanel onClose={() => setRules(false)} onSaved={load} />}
      {d && d.messages.length === 0 && <div className="sheet empty">No email connected yet. <Link to="/connections"><b>Connect Microsoft 365 or Gmail, or try it on demo data</b></Link>.</div>}
      {d && d.messages.length > 0 && <>
        <div className="kpis">
          <div className="kpi"><b>{d.stats.open}</b><span>open</span></div>
          <div className={`kpi ${d.stats.urgent ? 'red' : ''}`}><b>{d.stats.urgent}</b><span>urgent</span></div>
          <div className={`kpi ${d.stats.needsReply ? 'amber' : ''}`}><b>{d.stats.needsReply}</b><span>need a reply</span></div>
          <div className="kpi"><b>{d.stats.requests}</b><span>work requests</span></div>
          <div className="kpi"><b>${Math.round(d.stats.invoices).toLocaleString('en-CA')}</b><span>in invoices received</span></div>
        </div>
        <div className="filters">{[['open', 'Open'], ['urgent', 'Urgent'], ['reply', 'Needs reply'], ['request', 'Requests'], ['quote', 'Quotes'], ['complaint', 'Complaints'], ['safety', 'Safety'], ['invoice', 'Invoices'], ['all', 'All']].map(([k, l]) => <button key={k} className={`fchip ${f === k ? 'on' : ''}`} onClick={() => setF(k)}>{l}</button>)}</div>
        <div className="sheet">
          {list.length === 0 ? <div className="empty small">Nothing here.</div> : list.map((m: any) => (
            <div key={m.id} className={`mail ${m.state === 'done' ? 'done' : ''} ${m.urgency}`} onClick={() => setSel(m)}>
              <div className="row"><b className="small">{m.from_name || m.from_addr}</b>{m.urgency === 'urgent' && <span className="pill red">Urgent</span>}<span className={`pill ${CAT[m.category]?.[1]}`}>{CAT[m.category]?.[0]}</span>{m.needs_reply ? <span className="pill amber">Reply</span> : null}<span className="sp" /><span className="tiny mute">{new Date(m.received_at).toLocaleString('en-CA', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span></div>
              <div className="small" style={{ fontWeight: 600 }}>{m.subject}</div>
              <div className="small mute">{m.summary}</div>
              <div className="tiny" style={{ marginTop: 3 }}>{m.routed_to && m.routed_to !== '-' && <span className="mail-tag fwd">Forwarded to {m.routed_to}</span>}{m.customer && <span className="mail-tag">{m.customer}</span>}{m.job_number && <span className="mail-tag">{m.job_number}</span>}{m.amount ? <span className="mail-tag">${Number(m.amount).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span> : null}{m.action && <span style={{ color: 'var(--ink-2)' }}>→ {m.action}</span>}</div>
            </div>
          ))}
        </div>
      </>}
      {sel && <>
        <div className="panel-back" onClick={() => setSel(null)} />
        <div className="panel">
          <div className="panel-h"><div><div className="eyebrow">{CAT[sel.category]?.[0]} · {sel.mailbox}</div><h2>{sel.subject}</h2><div className="small mute">{sel.from_name} &lt;{sel.from_addr}&gt; · {new Date(sel.received_at).toLocaleString('en-CA')}</div></div><button className="x" onClick={() => setSel(null)}>×</button></div>
          <div className="panel-b">
            <div className="cf ok"><i /><span><b>{sel.summary}</b>{sel.action && <><br />Next: {sel.action}</>}</span></div>
            <div className="row wrap">{sel.customer_id && <Link to={`/customers/${sel.customer_id}`} className="btn ghost sm">{sel.customer}</Link>}{sel.job_id && <Link to={`/jobs/${sel.job_id}`} className="btn ghost sm">{sel.job_number}</Link>}</div>
            <div className="mail-body">{sel.body}</div>
          </div>
          <div className="panel-f">
            {(sel.category === 'request' || sel.category === 'safety' || sel.category === 'quote') && can(meta, 'jobs.write') && <button className="btn" onClick={() => setJobFrom(sel)}>Create job from this</button>}
            <span className="sp" /><button className="btn ghost" onClick={() => done(sel)}>{sel.state === 'done' ? 'Reopen' : 'Mark handled'}</button>
          </div>
        </div>
      </>}
      {jobFrom && <JobForm date={meta.today} customerId={jobFrom.customer_id ?? undefined} prefill={{ title: jobFrom.subject.replace(/^(re|fw|fwd):\s*/i, '').replace(/^urgent:\s*/i, ''), scope: `${jobFrom.summary}\n\nFrom ${jobFrom.from_name}: ${jobFrom.body.slice(0, 600)}`, priority: jobFrom.urgency === 'urgent' ? 'urgent' : 'normal' }}
        onClose={() => setJobFrom(null)} onSaved={async (id) => { await api(`/api/ops/connect/inbox/${jobFrom.id}`, { method: 'PATCH', json: { state: 'done', job_id: id } }); setJobFrom(null); setSel(null); go(`/jobs/${id}`); }} />}
    </>
  );
}

export function Spend() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [view, setView] = useState<'review' | 'person' | 'unit' | 'job' | 'all'>('review');
  const load = () => api('/api/ops/connect/spend').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  if (!meta) return null;
  async function review(x: any, state: string) { const note = state === 'query' ? prompt('What do you want to ask them?') ?? '' : ''; await api(`/api/ops/connect/spend/${x.id}`, { method: 'PATCH', json: { review: state, note } }); load(); }
  const $ = (n: number) => `$${n.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const flagged = (d?.transactions ?? []).filter((x: any) => x.flags.length && x.review === 'open');
  const group = view === 'person' ? d?.byPerson : view === 'unit' ? d?.byUnit : view === 'job' ? d?.byJob : null;
  return (
    <>
      <div className="head"><div><h1>Spend</h1></div><Link to="/connections" className="btn ghost sm">Connections</Link></div>
      {d && d.transactions.length === 0 && <div className="sheet empty">No card data yet. <Link to="/connections"><b>Upload a fuel card or bank statement, or try it on demo data</b></Link>.</div>}
      {d && d.transactions.length > 0 && <>
        <div className="kpis">
          <div className="kpi"><b>{$(d.totals.total).replace(/\.\d+$/, '')}</b><span>last 30 days</span></div>
          <div className="kpi"><b>{$(d.totals.fuel).replace(/\.\d+$/, '')}</b><span>fuel · {d.totals.litres.toLocaleString('en-CA')} L</span></div>
          <div className={`kpi ${d.totals.flagged ? 'red' : 'green'}`}><b>{d.totals.flagged}</b><span>to review</span></div>
          <div className="kpi"><b>{d.totals.matchedToJob}%</b><span>matched to a job</span></div>
        </div>
        <div className="filters"><div className="seg">{([['review', `To review · ${flagged.length}`], ['person', 'By person'], ['unit', 'By truck'], ['job', 'By job'], ['all', 'All charges']] as const).map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}</div></div>
        {view === 'review' && <div className="sheet">{flagged.length === 0 ? <div className="empty small">Nothing to review. Every charge matches the board.</div> : flagged.map((x: any) => (
          <div key={x.id} className="mail urgent">
            <div className="row"><b>{$(x.amount)}</b><span className="small">{x.merchant}{x.city ? `, ${x.city}` : ''}</span><span className="sp" /><span className="tiny mute">{dayLabel(x.posted_at.slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric' })} {x.posted_at.slice(11)}</span></div>
            <div className="small">{x.person ?? <span style={{ color: 'var(--red)' }}>Unknown cardholder ({x.cardholder || `card ${x.card}`})</span>}{x.unit_no ? ` · ${x.unit_no}` : ''}{x.litres ? ` · ${Math.round(x.litres)} L` : ''}{x.job_number ? ` · ${x.job_number}` : ''}</div>
            <div className="tiny" style={{ color: 'var(--red)', fontWeight: 600 }}>{x.flags.join(' · ')}</div>
            <div className="row" style={{ marginTop: 6 }}><button className="btn sm ghost" onClick={() => review(x, 'ok')}>Looks fine</button><button className="btn sm ghost" onClick={() => review(x, 'query')}>Ask them about it</button>{x.person_id && <Link to={`/people/${x.person_id}`} className="small mute">Their record</Link>}</div>
          </div>))}</div>}
        {group && <div className="sheet scroll-x"><table className="log"><thead><tr><th>{view === 'person' ? 'Person' : view === 'unit' ? 'Truck' : 'Job'}</th><th className="n">Charges</th><th className="n">Fuel</th><th className="n">Litres</th><th className="n">Total</th><th className="n">To review</th></tr></thead>
          <tbody>{group.map((g: any) => <tr key={g.key}><td><b>{g.key}</b></td><td className="n">{g.n}</td><td className="n">{$(g.fuel)}</td><td className="n">{g.litres || '—'}</td><td className="n"><b>{$(g.total)}</b></td><td className="n">{g.flagged ? <span className="pill red">{g.flagged}</span> : ''}</td></tr>)}</tbody></table></div>}
        {view === 'all' && <div className="sheet scroll-x"><table className="log"><thead><tr><th>When</th><th>Who / truck</th><th>Merchant</th><th>Job</th><th className="n">Litres</th><th className="n">Amount</th></tr></thead>
          <tbody>{d.transactions.map((x: any) => <tr key={x.id} className={x.job_id ? 'click' : ''} onClick={() => x.job_id && go(`/jobs/${x.job_id}`)}><td className="small">{x.posted_at.replace('T', ' ')}</td><td className="small">{x.person ?? x.cardholder}<div className="tiny mute">{x.unit_no ?? ''} · card {x.card}</div></td><td className="small">{x.merchant}<div className="tiny mute">{x.category}</div></td><td className="small">{x.job_number ?? '—'}</td><td className="n small">{x.litres ? Math.round(x.litres) : ''}</td><td className="n">{$(x.amount)}{x.flags.length ? <span className="dot" style={{ background: x.review === 'open' ? 'var(--red)' : 'var(--faint)', marginLeft: 6 }} /> : null}</td></tr>)}</tbody></table></div>}
        <p className="tiny faint" style={{ marginTop: 8 }}>Checks: card not assigned to anyone, no work booked that day, purchases before 5 AM or after 10 PM, more litres than the truck's tank, two fills within 3 hours, merchants that look personal, and single charges over $1,500.</p>
      </>}
    </>
  );
}

const CATS: [string, string][] = [['', 'Any kind'], ['safety', 'Safety'], ['request', 'Work request'], ['schedule', 'Schedule change'], ['complaint', 'Complaint'], ['invoice', 'Invoice'], ['quote', 'Quote request'], ['ticket', 'Ticket / paperwork']];
function RulesPanel({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null);
  const [f, setF] = useState({ name: '', match_category: '', match_urgency: '', match_text: '', forward_role: 'dispatcher', forward_person: '', email_copy: false });
  const load = () => api('/api/ops/connect/rules').then(setD);
  useEffect(() => { load(); }, []);
  const write = can(meta, 'connect');
  async function add() { try { const r = await api('/api/ops/connect/rules', { method: 'POST', json: f }); toast(`Rule saved. ${r.routed} emails forwarded.`); setF({ ...f, name: '', match_text: '' }); load(); onSaved(); } catch (e: any) { toast(e.message); } }
  async function toggle(r: any, k: string) { await api(`/api/ops/connect/rules/${r.id}`, { method: 'PATCH', json: { [k]: !r[k] } }); load(); }
  async function del(r: any) { await api(`/api/ops/connect/rules/${r.id}`, { method: 'DELETE' }); load(); }
  const who = (r: any) => r.forward_person ? d?.people.find((p: any) => p.id === r.forward_person)?.name : ({ owner: 'Owner', dispatcher: 'Dispatch', office: 'Office', sales: 'Sales' } as any)[r.forward_role];
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel" style={{ width: 560 }}>
        <div className="panel-h"><div><div className="eyebrow">Inbox</div><h2>Forwarding rules</h2><div className="tiny mute">After the AI sorts each email, these rules send it to the right people: in the app and as a phone notification, plus an email copy if you tick it.</div></div><button className="x" onClick={onClose}>×</button></div>
        <div className="panel-b">
          {!d ? <div className="skeleton" /> : d.rules.map((r: any) => (
            <div key={r.id} className={`rule ${r.active ? '' : 'off'}`}>
              <div style={{ flex: 1 }}><b className="small">{r.name}</b><div className="tiny mute">{[CATS.find(c => c[0] === r.match_category)?.[1] ?? 'Any kind', r.match_urgency === 'urgent' ? 'urgent only' : '', r.match_text ? `mentions “${r.match_text}”` : ''].filter(Boolean).join(' · ')} → <b>{who(r)}</b>{r.email_copy ? ' · + email copy' : ''}</div></div>
              {write && <><label className="row tiny"><input type="checkbox" checked={!!r.active} onChange={() => toggle(r, 'active')} /> On</label><button className="x" style={{ fontSize: 16, margin: 0 }} onClick={() => del(r)}>×</button></>}
            </div>
          ))}
          {write && <div className="sheet sheet-b stack" style={{ gap: 8 }}>
            <div className="eyebrow">New rule</div>
            <input className="input" placeholder="Name, e.g. Anything from Silverberry to Dana" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
            <div className="two"><select className="select" value={f.match_category} onChange={e => setF({ ...f, match_category: e.target.value })}>{CATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              <select className="select" value={f.match_urgency} onChange={e => setF({ ...f, match_urgency: e.target.value })}><option value="">Any urgency</option><option value="urgent">Urgent only</option></select></div>
            <input className="input" placeholder="Only if it mentions… (optional, e.g. a customer or LSD)" value={f.match_text} onChange={e => setF({ ...f, match_text: e.target.value })} />
            <div className="two"><select className="select" value={f.forward_person ? 'person' : f.forward_role} onChange={e => setF({ ...f, forward_role: e.target.value === 'person' ? '' : e.target.value, forward_person: e.target.value === 'person' ? (d?.people[0]?.id ?? '') : '' })}><option value="dispatcher">To dispatch</option><option value="owner">To the owner</option><option value="office">To the office</option><option value="sales">To sales</option><option value="person">To a person…</option></select>
              {f.forward_person ? <select className="select" value={f.forward_person} onChange={e => setF({ ...f, forward_person: e.target.value })}>{d?.people.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select> : <label className="row small"><input type="checkbox" checked={f.email_copy} onChange={e => setF({ ...f, email_copy: e.target.checked })} /> Also send an email copy</label>}</div>
            <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={add} disabled={!f.name}>Save rule</button>
          </div>}
        </div>
      </div>
    </>
  );
}
