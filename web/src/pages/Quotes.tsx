// Quotes: list, editor (lines from the price book), send, accepted → job; the customer's accept page; portal list.
import { useEffect, useState } from 'react';
import { api, fmtInt } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, dayLabel, typeLabel } from '../ops';
import { SignaturePad } from './Tickets';

const $ = (n: number) => `$${(n ?? 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const $0 = (n: number) => `$${fmtInt(Math.round(n ?? 0))}`;
const TONE: Record<string, string> = { draft: '', sent: 'amber', accepted: 'green', declined: 'red', void: '', expired: '' };

export default function Quotes() {
  const { meta } = useMeta(); const { go } = useRoute();
  const [d, setD] = useState<any>(null), [f, setF] = useState('open'), [adding, setAdding] = useState(false);
  useEffect(() => { api('/api/ops/quotes').then(setD).catch(e => toast(e.message)); }, []);
  if (!meta) return null;
  const list = (d?.quotes ?? []).filter((q: any) => f === 'all' || (f === 'open' ? ['draft', 'sent'].includes(q.status) || (q.status === 'accepted' && !q.job_id) : q.status === f));
  return (
    <>
      <div className="head"><div><div className="eyebrow">{meta.company.name}</div><h1 style={{ marginTop: 6 }}>Quotes</h1><p>Built from the price book. The customer accepts from a link; one click makes the job and sets their rates.</p></div><button className="btn" onClick={() => setAdding(!adding)}>New quote</button></div>
      {adding && <NewQuote onDone={id => go(`/quotes/${id}`)} />}
      {d && <div className="grid g3 home-kpis">
        <div className="sheet stat"><div className="eyebrow">Waiting on customers</div><div className="v">{$0(d.totals.waiting)}</div><div className="d">incl. GST</div></div>
        <div className="sheet stat"><div className="eyebrow">Accepted, not booked</div><div className="v" style={{ color: d.totals.accepted_not_booked ? 'var(--amber)' : undefined }}>{$0(d.totals.accepted_not_booked)}</div><div className="d">make the job</div></div>
        <div className="sheet stat"><div className="eyebrow">Won · 90 days</div><div className="v">{$0(d.totals.won_90)}</div><div className="d">accepted quotes</div></div>
      </div>}
      <div className="filters" style={{ marginTop: 14 }}><div className="seg">{[['open', 'Open'], ['accepted', 'Accepted'], ['declined', 'Declined'], ['all', 'All']].map(([k, l]) => <button key={k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{l}</button>)}</div></div>
      <div className="sheet scroll-x">{!d ? <Skeleton rows={6} /> : !list.length ? <div className="empty">No quotes here.</div> : <table className="log cards"><thead><tr><th>Quote</th><th>Customer</th><th>Valid until</th><th>Status</th><th className="n">Total</th></tr></thead>
        <tbody>{list.map((q: any) => <tr key={q.id} className="click" onClick={() => go(`/quotes/${q.id}`)}><td><b className="mono">{q.number}</b><div className="tiny mute">{q.title}</div></td><td className="small">{q.customer}</td><td className="small">{q.valid_until}</td><td><span className={`pill ${TONE[q.status]}`}>{q.status === 'accepted' && !q.job_id ? 'Accepted · make the job' : q.status_label}</span>{q.job_number && <div className="tiny mute">{q.job_number}</div>}</td><td className="n"><b>{$(q.total)}</b></td></tr>)}</tbody></table>}</div>
    </>
  );
}

export function NewQuote({ customerId, opportunityId, onDone }: { customerId?: string; opportunityId?: string; onDone: (id: string) => void }) {
  const { meta } = useMeta();
  const [custs, setCusts] = useState<any[]>([]), [opps, setOpps] = useState<any[]>([]);
  const [who, setWho] = useState(customerId ? `c:${customerId}` : opportunityId ? `o:${opportunityId}` : ''), [title, setTitle] = useState(''), [type, setType] = useState('vac'), [qty, setQty] = useState(1), [hours, setHours] = useState(10), [busy, setBusy] = useState(false);
  useEffect(() => { if (!customerId && !opportunityId) { api('/api/ops/customers').then(r => setCusts(r.customers)).catch(() => {}); api('/api/ops/crm').then(r => setOpps(r.opportunities.filter((o: any) => !o.customer_id && !['won', 'lost'].includes(o.stage)))).catch(() => {}); } }, []);
  async function save() { setBusy(true); try { const r = await api('/api/ops/quotes', { method: 'POST', json: { customer_id: who.startsWith('c:') ? who.slice(2) : undefined, opportunity_id: who.startsWith('o:') ? who.slice(2) : undefined, title, needs: [{ type, qty }], hours } }); onDone(r.id); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  return (
    <div className="sheet" style={{ marginBottom: 14 }}><div className="sheet-b row wrap" style={{ gap: 8 }}>
      {!customerId && !opportunityId && <select className="input" style={{ flex: '1 1 200px' }} value={who} onChange={e => setWho(e.target.value)}><option value="">Customer or prospect…</option><optgroup label="Customers">{custs.map(c => <option key={c.id} value={`c:${c.id}`}>{c.name}</option>)}</optgroup>{opps.length > 0 && <optgroup label="Prospects">{opps.map(o => <option key={o.id} value={`o:${o.id}`}>{o.name}</option>)}</optgroup>}</select>}
      <input className="input" style={{ flex: '2 1 220px' }} placeholder="What's the work? e.g. Hydrovac daylighting, 6 crossings" value={title} onChange={e => setTitle(e.target.value)} />
      <select className="input" style={{ flex: '0 1 150px' }} value={type} onChange={e => setType(e.target.value)}>{(meta?.types ?? []).filter((t: any) => t.powered).map((t: any) => <option key={t.code} value={t.code}>{t.label}</option>)}</select>
      <input className="input mono" style={{ width: 64 }} type="number" min={1} value={qty} onChange={e => setQty(Number(e.target.value))} aria-label="Trucks" />
      <input className="input mono" style={{ width: 72 }} type="number" min={1} value={hours} onChange={e => setHours(Number(e.target.value))} aria-label="Hours" />
      <button className="btn" onClick={save} disabled={busy || !who || !title}>{busy ? 'Starting…' : 'Start quote'}</button>
      <div className="tiny mute" style={{ width: '100%' }}>Trucks × hours start the first line at the customer's rate; add mileage, disposal and the rest next.</div>
    </div></div>
  );
}

export function QuotePage({ id }: { id: string }) {
  const { meta } = useMeta(); const { go } = useRoute();
  const [q, setQ] = useState<any>(null), [lines, setLines] = useState<any[]>([]), [dirty, setDirty] = useState(false), [busy, setBusy] = useState(''), [to, setTo] = useState('');
  const load = () => api(`/api/ops/quotes/${id}`).then(r => { setQ(r); setLines(r.lines); setDirty(false); setTo(r.sent_to || r.contact_email || ''); }).catch(e => toast(e.message));
  useEffect(() => { load(); }, [id]);
  if (!q || !meta) return <Skeleton rows={8} />;
  const edit = ['draft', 'sent'].includes(q.status) && q.status !== 'expired';
  const sub = lines.reduce((n, l) => n + (Number(l.qty) || 0) * (Number(l.rate) || 0), 0);
  const set = (i: number, k: string, v: any) => { setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l)); setDirty(true); };
  async function patch(b: any) { try { await api(`/api/ops/quotes/${id}`, { method: 'PATCH', json: b }); load(); } catch (e: any) { toast(e.message); } }
  async function act(kind: string, body?: any) {
    setBusy(kind);
    try {
      if (dirty) await api(`/api/ops/quotes/${id}`, { method: 'PATCH', json: { lines } });
      if (kind === 'send') { const r = await api(`/api/ops/quotes/${id}/send`, { method: 'POST', json: { to } }); toast(r.emailed ? `Sent to ${r.to}` : 'Ready: copy the link to share it'); }
      if (kind === 'job') { const r = await api(`/api/ops/quotes/${id}/job`, { method: 'POST' }); toast(r.rates?.length ? `Job ${r.number} made; customer rates set from the quote` : `Job ${r.number} made`); go(`/jobs/${r.job_id}`); return; }
      if (kind === 'status') await api(`/api/ops/quotes/${id}/status`, { method: 'POST', json: body });
      if (kind === 'save') toast('Saved');
      load();
    } catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  return (
    <>
      <div className="ent-head">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="crumb"><Link to="/quotes">Quotes</Link></div>
          <div className="row wrap"><h1 className="mono">{q.number}</h1><span className={`pill ${TONE[q.status]}`}>{q.status_label}</span></div>
          <div className="mute small" style={{ marginTop: 4 }}>{q.customer_id ? <Link to={`/customers/${q.customer_id}`}>{q.customer}</Link> : <>{q.opportunity} (prospect)</>}{q.sent_at ? ` · sent ${dayLabel(q.sent_at.slice(0, 10), { month: 'short', day: 'numeric' })} to ${q.sent_to}` : ''}{q.accepted_at ? ` · accepted by ${q.accepted_name}${q.po ? `, PO ${q.po}` : ''}` : ''}{q.decline_reason ? ` · declined: ${q.decline_reason}` : ''}</div>
        </div>
        <div className="row wrap">
          {q.status === 'accepted' && !q.job_id && can(meta, 'jobs.write') && <button className="btn" onClick={() => act('job')} disabled={!!busy}>{busy === 'job' ? 'Making…' : 'Make the job'}</button>}
          {q.job_id && <Link to={`/jobs/${q.job_id}`} className="btn ghost">Job {q.job_number}</Link>}
          {q.status === 'sent' && <><button className="btn ghost sm" onClick={() => { const n = prompt('Who accepted it?'); if (n) act('status', { status: 'accepted', name: n }); }}>Accepted by phone</button><button className="btn ghost sm" onClick={() => { const r = prompt('Why did they decline?'); if (r) act('status', { status: 'declined', reason: r }); }}>Declined</button></>}
          {['draft', 'sent', 'expired'].includes(q.status) && <button className="btn ghost sm" onClick={() => confirm('Void this quote?') && act('status', { status: 'void' })}>Void</button>}
        </div>
      </div>
      <div className="ent-grid">
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Work</h2></div>
            <div className="sheet-b stack" style={{ gap: 8 }}>
              <input className="input" defaultValue={q.title} disabled={!edit} onBlur={e => e.target.value !== q.title && patch({ title: e.target.value })} />
              <textarea className="input" rows={3} placeholder="Scope the customer will see" defaultValue={q.scope} disabled={!edit} onBlur={e => e.target.value !== q.scope && patch({ scope: e.target.value })} />
              <div className="row wrap" style={{ gap: 8 }}>
                <label className="field" style={{ margin: 0 }}><span className="tiny mute">Start</span><input className="input sm mono" type="date" defaultValue={q.est_date} disabled={!edit} onBlur={e => patch({ est_date: e.target.value })} /></label>
                <label className="field" style={{ margin: 0 }}><span className="tiny mute">Valid until</span><input className="input sm mono" type="date" defaultValue={q.valid_until} disabled={!edit} onBlur={e => patch({ valid_until: e.target.value })} /></label>
                {q.sites.length > 0 && <label className="field" style={{ margin: 0 }}><span className="tiny mute">Site</span><select className="input sm" value={q.site_id ?? ''} disabled={!edit} onChange={e => patch({ site_id: e.target.value })}><option value="">None</option>{q.sites.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
                <span className="small mute" style={{ alignSelf: 'end' }}>{q.needs.map((n: any) => `${n.qty} × ${typeLabel(meta.types, n.type)}`).join(', ')} · {q.hours} h/day</span>
              </div>
            </div>
          </div>
          <div className="sheet scroll-x">
            <div className="sheet-h"><h2>Lines</h2><span className="tiny mute">customer's own rates are used where they have them</span></div>
            <table className="log dense"><thead><tr><th>Item</th><th className="n">Qty</th><th>Unit</th><th className="n">Rate</th><th className="n">Amount</th><th /></tr></thead>
              <tbody>{lines.map((l, i) => <tr key={i}>
                <td><input className="input sm" value={l.label} disabled={!edit} onChange={e => set(i, 'label', e.target.value)} />{l.book_rate != null && Math.abs(l.book_rate - l.rate) > 0.005 && <div className="tiny" style={{ color: 'var(--amber)' }}>price book {$(l.book_rate)}</div>}</td>
                <td className="n"><input className="input sm mono" style={{ width: 80, textAlign: 'right' }} type="number" value={l.qty} disabled={!edit} onChange={e => set(i, 'qty', e.target.value)} /></td>
                <td className="small">{l.uom}</td>
                <td className="n"><input className="input sm mono" style={{ width: 90, textAlign: 'right' }} type="number" step="0.01" value={l.rate} disabled={!edit} onChange={e => set(i, 'rate', e.target.value)} /></td>
                <td className="n mono">{$((Number(l.qty) || 0) * (Number(l.rate) || 0))}</td>
                <td>{edit && <button className="x" aria-label="Remove" onClick={() => { setLines(lines.filter((_, j) => j !== i)); setDirty(true); }}>×</button>}</td></tr>)}</tbody></table>
            {edit && <div className="sheet-b row wrap" style={{ gap: 6, borderTop: '1px solid var(--rule-2)' }}>
              <select className="input sm" value="" onChange={e => { const p = q.book.find((x: any) => x.id === e.target.value); if (p) { setLines([...lines, { price_item_id: p.id, code: p.code, label: p.label, kind: p.kind, uom: p.uom, qty: 1, rate: p.rate, book_rate: p.rate }]); setDirty(true); } }}><option value="">Add from the price book…</option>{q.book.map((p: any) => <option key={p.id} value={p.id}>{p.label} · {$(p.rate)}/{p.uom}{p.special ? ' (their rate)' : ''}</option>)}</select>
              <span className="sp" />{dirty && <button className="btn sm" onClick={() => act('save')} disabled={!!busy}>Save lines</button>}
            </div>}
            <div className="sign-sum" style={{ margin: '0 16px 16px' }}><div><span>Subtotal</span><span /><b>{$(sub)}</b></div><div><span>GST 5%</span><span /><b>{$(sub * 0.05)}</b></div><div className="grand"><span>Total</span><span /><b>{$(sub * 1.05)}</b></div></div>
          </div>
        </div>
        <div className="stack" style={{ gap: 14 }}>
          {edit && <div className="sheet"><div className="sheet-h"><h2>{q.status === 'sent' ? 'Send again' : 'Send to the customer'}</h2></div><div className="sheet-b stack" style={{ gap: 8 }}>
            {q.contacts.length > 0 && <select className="input" value={q.contacts.find((k: any) => k.email === to)?.id ?? ''} onChange={e => { const k = q.contacts.find((x: any) => x.id === e.target.value); if (k) { setTo(k.email); patch({ contact_id: k.id }); } }}><option value="">Pick a contact…</option>{q.contacts.filter((k: any) => k.email).map((k: any) => <option key={k.id} value={k.id}>{k.name}{k.role ? ` · ${k.role}` : ''}</option>)}</select>}
            <input className="input" placeholder="email" value={to} onChange={e => setTo(e.target.value)} />
            <button className="btn" onClick={() => act('send')} disabled={!!busy || !to || sub <= 0}>{busy === 'send' ? 'Sending…' : `Send ${$(sub * 1.05)}`}</button>
            <div className="tiny mute">They get a private link to review and accept (typed name, signature optional) or decline. Customers also see it in their portal.</div>
          </div></div>}
          {q.link && <div className="sheet"><div className="sheet-h"><h2>Customer link</h2></div><div className="sheet-b stack" style={{ gap: 6 }}><input className="input mono sm" readOnly value={q.link} onFocus={e => e.target.select()} /><button className="btn ghost sm" style={{ alignSelf: 'start' }} onClick={() => { navigator.clipboard?.writeText(q.link); toast('Copied'); }}>Copy</button></div></div>}
          <div className="sheet"><div className="sheet-h"><h2>Internal notes</h2></div><div className="sheet-b"><textarea className="input" rows={3} placeholder="Never shown to the customer" defaultValue={q.notes} onBlur={e => e.target.value !== q.notes && patch({ notes: e.target.value })} disabled={!edit} /></div></div>
        </div>
      </div>
    </>
  );
}

/** The customer's page from the emailed link (no sign-in). */
export function QuoteAccept({ token }: { token: string }) {
  const [d, setD] = useState<any>(null), [err, setErr] = useState(''), [name, setName] = useState(''), [po, setPo] = useState(''), [sig, setSig] = useState(''), [mode, setMode] = useState(''), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState('');
  const base = `/api/quote/${encodeURIComponent(token)}`;
  useEffect(() => { fetch(base).then(async r => { const j: any = await r.json(); if (!r.ok) throw new Error(j.error); setD(j); }).catch(e => setErr(e.message)); }, []);
  async function submit(decision: string) { setBusy(true); try { const r = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision, name, po, reason, data: sig }) }); const j: any = await r.json(); if (!r.ok) throw new Error(j.error); setDone(decision); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  if (err) return <div className="auth-form" style={{ minHeight: '100%' }}><div className="box stack" style={{ textAlign: 'center' }}><img src="/logo.svg" alt="" style={{ width: 44, height: 44, borderRadius: 10, margin: '0 auto' }} /><h1 style={{ fontSize: 22 }}>{err}</h1><p className="mute">Ask the company that sent it for a new link.</p></div></div>;
  if (!d) return <div className="approve-wrap"><Skeleton rows={8} /></div>;
  const q = d.quote;
  return (
    <div className="approve-wrap">
      <div className="row" style={{ marginBottom: 16 }}><img src="/logo.svg" alt="" style={{ width: 28, height: 28, borderRadius: 6 }} /><b>{d.company}</b><span className="sp" /><span className="tiny mute">Quote</span></div>
      <div className="sheet">
        <div className="sheet-h"><div><h1 style={{ fontSize: 22 }}>{q.title}</h1><div className="small mute">{q.number} · {q.customer}{q.site ? ` · ${q.site}${q.lsd ? ` (${q.lsd})` : ''}` : ''}{q.est_date ? ` · from ${dayLabel(q.est_date, { month: 'short', day: 'numeric' })}` : ''}</div></div><span className={`pill ${TONE[q.status]}`}>{q.status === 'sent' ? `Valid until ${q.valid_until}` : q.status_label}</span></div>
        {q.scope && <div className="sheet-b small" style={{ whiteSpace: 'pre-wrap' }}>{q.scope}</div>}
        <div className="sign-sum" style={{ margin: '0 16px 16px' }}>{q.lines.map((l: any, i: number) => <div key={i}><span>{l.label}</span><span className="mute">{l.qty} {l.uom} × {$(l.rate)}</span><b>{$(l.amount)}</b></div>)}<div><span>GST 5%</span><span /><b>{$(q.gst)}</b></div><div className="grand"><span>Total</span><span /><b>{$(q.total)}</b></div></div>
      </div>
      {done ? <div className={`cf ${done === 'accept' ? 'ok' : 'warn'}`} style={{ marginTop: 14 }}><i>✓</i>{done === 'accept' ? `Accepted. Thanks, ${name.split(' ')[0]}. ${d.company} will be in touch to book it.` : `Thanks for letting ${d.company} know.`}</div>
        : q.status !== 'sent' ? <div className="cf ok" style={{ marginTop: 14 }}><i>✓</i>This quote is {q.status_label.toLowerCase()}{q.accepted_name ? ` (${q.accepted_name})` : ''}.</div>
        : <div className="sheet" style={{ marginTop: 14 }}><div className="sheet-b stack" style={{ gap: 12 }}>
          <div className="field"><label>Your name</label><input className="input" autoComplete="name" value={name} onChange={e => setName(e.target.value)} /></div>
          {mode === 'decline' ? <div className="field"><label>Anything we should know? (optional)</label><textarea className="input" rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. went with another contractor, timing" /></div>
            : <><div className="field"><label>PO or AFE (optional)</label><input className="input" value={po} onChange={e => setPo(e.target.value)} /></div><SignaturePad onChange={setSig} /><div className="tiny mute">Signing is optional. Typing your name and accepting is enough.</div></>}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {mode === 'decline' ? <><button className="btn ghost" onClick={() => setMode('')}>Back</button><span className="sp" /><button className="btn danger" disabled={busy || !name.trim()} onClick={() => submit('decline')}>Decline quote</button></>
              : <><button className="btn ghost" onClick={() => setMode('decline')}>Decline</button><span className="sp" /><button className="btn" disabled={busy || !name.trim()} onClick={() => submit('accept')}>{busy ? 'Accepting…' : `Accept ${$(q.total)}`}</button></>}
          </div>
        </div></div>}
      <p className="tiny mute" style={{ textAlign: 'center', marginTop: 18 }}>Sent with Service Road Ops</p>
    </div>
  );
}

/** Portal: the customer's quotes. */
export function PortalQuotes() {
  const [d, setD] = useState<any>(null), [open, setOpen] = useState<string | null>(null), [name, setName] = useState(''), [po, setPo] = useState('');
  const load = () => api('/api/ops/portal/quotes').then(setD).catch(() => setD({ quotes: [] }));
  useEffect(() => { load(); }, []);
  async function accept(id: string) { try { await api(`/api/ops/portal/quotes/${id}/accept`, { method: 'POST', json: { name, po } }); toast('Accepted'); setOpen(null); load(); } catch (e: any) { toast(e.message); } }
  if (!d || !d.quotes.length) return null;
  return (
    <div className="sheet" style={{ marginTop: 14 }}>
      <div className="sheet-h"><h2>Quotes</h2><span className="tiny mute">{d.quotes.filter((q: any) => q.status === 'sent').length} waiting for you</span></div>
      {d.quotes.map((q: any) => <div key={q.id}>
        <div className="hrow click" onClick={() => setOpen(open === q.id ? null : q.id)}><div><b className="small">{q.title}</b><div className="tiny mute">{q.number}{q.site ? ` · ${q.site}` : ''} · valid until {q.valid_until}</div></div><div style={{ textAlign: 'right' }}><div className="small mono">{$(q.total)}</div><span className={`pill ${TONE[q.status]}`}>{q.status === 'sent' ? 'Needs your answer' : q.status_label}</span></div></div>
        {open === q.id && <div className="sheet-b stack" style={{ gap: 8, background: 'var(--paper)' }}>
          {q.scope && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{q.scope}</div>}
          <div className="sign-sum">{q.lines.map((l: any, i: number) => <div key={i}><span>{l.label}</span><span className="mute">{l.qty} {l.uom} × {$(l.rate)}</span><b>{$(l.amount)}</b></div>)}<div className="grand"><span>Total incl. GST</span><span /><b>{$(q.total)}</b></div></div>
          {q.status === 'sent' && <div className="row wrap" style={{ gap: 6 }}><input className="input" style={{ flex: '1 1 160px' }} placeholder="Your name" value={name} onChange={e => setName(e.target.value)} /><input className="input" style={{ flex: '1 1 120px' }} placeholder="PO / AFE (optional)" value={po} onChange={e => setPo(e.target.value)} /><button className="btn sm" disabled={!name.trim()} onClick={() => accept(q.id)}>Accept</button></div>}
        </div>}
      </div>)}
    </div>
  );
}
