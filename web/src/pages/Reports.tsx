// Scheduled reports: pick a report and when it arrives; see every one sent; owners review customer reports first.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { toast, Skeleton } from '../ui';
import { useMeta, plural } from '../ops';

const CAD: Record<string, string> = { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Weekly', period_end: 'When a pay period closes' };
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STATUS: Record<string, [string, string]> = { sent: ['Sent', ''], awaiting_approval: ['Waiting for your review', 'amber'], declined: ['Not sent', ''], failed: ['Failed', 'red'], sending: ['Sending', ''] };
const when = (iso: string) => iso ? new Date(iso).toLocaleString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const localWhen = (l: string) => l ? new Date(l + ':00Z').toLocaleString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) : '';

export default function Reports() {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null);
  const [run, setRun] = useState<string | null>(new URLSearchParams(location.search).get('run'));
  const [adding, setAdding] = useState(false);
  const load = () => api('/api/ops/reports').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  if (!meta) return null;
  if (!d) return <Skeleton rows={8} />;
  const mine = d.schedules.filter((s: any) => s.mine), others = d.schedules.filter((s: any) => !s.mine);
  return (
    <>
      <div className="head">
        <div><div className="eyebrow">{meta.company.name}</div><h1 style={{ marginTop: 6 }}>Scheduled reports</h1><p>Written by AI from the records, every figure linked to its source, sent by email and to your phone.</p></div>
        <button className="btn" onClick={() => setAdding(true)}>New report</button>
      </div>
      {d.awaiting > 0 && d.can_approve && <div className="banner sample">{plural(d.awaiting, 'customer report')} waiting for your review before it goes out.</div>}
      {adding && <NewSchedule types={d.types} onDone={() => { setAdding(false); load(); }} />}
      <div className="sheet">
        <div className="sheet-h"><h2>Your reports</h2><span className="tiny mute">{mine.length}</span></div>
        {!mine.length ? <div className="sheet-b small mute">Nothing scheduled. Add a daily operations summary for 6 a.m., for example.</div> : mine.map((s: any) => <ScheduleRow key={s.id} s={s} types={d.types} onChange={load} onRun={id => { setRun(id); load(); }} />)}
      </div>
      {others.length > 0 && <div className="sheet" style={{ marginTop: 14 }}>
        <div className="sheet-h"><h2>Everyone else's</h2><span className="tiny mute">{others.length}</span></div>
        {others.map((s: any) => <ScheduleRow key={s.id} s={s} types={d.types} onChange={load} onRun={id => { setRun(id); load(); }} />)}
      </div>}
      <div className="sheet scroll-x" style={{ marginTop: 14 }}>
        <div className="sheet-h"><h2>Sent and waiting</h2><span className="tiny mute">test accounts and placeholder addresses get the in-app copy only</span></div>
        {!d.runs.length ? <div className="empty">Nothing sent yet.</div> : <table className="log cards"><thead><tr><th>Report</th><th>To</th><th>When</th><th>Status</th></tr></thead>
          <tbody>{d.runs.map((r: any) => <tr key={r.id} className="click" onClick={() => setRun(r.id)}>
            <td><b className="small">{r.title}</b><div className="tiny mute">{r.period_from === r.period_to ? r.period_from : `${r.period_from} to ${r.period_to}`}{r.ai ? '' : ' · facts only (AI unavailable)'}</div></td>
            <td className="small">{r.recipients.map((x: any) => `${x.email}${x.delivered === 'outbox' ? ' (in-app)' : x.delivered === 'failed' ? ' (failed)' : ''}`).join(', ')}</td>
            <td className="small">{when(r.sent_at || r.created_at)}</td>
            <td><span className={`pill ${STATUS[r.status]?.[1] ?? ''}`}>{STATUS[r.status]?.[0] ?? r.status}</span></td></tr>)}</tbody></table>}
      </div>
      {run && <RunView id={run} canApprove={d.can_approve} onClose={() => { setRun(null); history.replaceState(null, '', '/scheduled'); }} onDone={() => { setRun(null); load(); }} />}
    </>
  );
}

function ScheduleRow({ s, types, onChange, onRun }: { s: any; types: any[]; onChange: () => void; onRun: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const ty = types.find(t => t.key === s.type);
  async function patch(b: any) { try { await api(`/api/ops/reports/schedules/${s.id}`, { method: 'PATCH', json: b }); onChange(); } catch (e: any) { toast(e.message); } }
  async function now() { setBusy(true); try { const r = await api(`/api/ops/reports/schedules/${s.id}/run`, { method: 'POST' }); toast(r.status === 'awaiting_approval' ? 'Written: waiting for an owner to review' : 'Sent'); onRun(r.id); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  async function del() { if (!confirm('Stop this report?')) return; try { await api(`/api/ops/reports/schedules/${s.id}`, { method: 'DELETE' }); onChange(); } catch (e: any) { toast(e.message); } }
  return (
    <div className="hrow" style={{ alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
        <b className="small">{ty?.label ?? s.type}{s.customer ? `: ${s.customer}` : ''}</b>{!s.mine && <span className="tiny mute"> · {s.owner}</span>}
        <div className="tiny mute">{CAD[s.cadence]}{s.cadence === 'weekly' ? ` on ${DOW[s.dow]}` : ''} at {s.at_time}{s.active ? ` · next ${localWhen(s.next_local)}` : ' · paused'}{s.type === 'weekly_customer' ? ` · to ${s.recipients.join(', ')} · ${s.approved ? (s.auto_send ? 'sends without review' : 'owner reviews each one') : 'owner reviews the first one'}` : ''}</div>
      </div>
      <div className="row" style={{ gap: 6 }}>
        <input className="input sm mono" type="time" defaultValue={s.at_time} style={{ width: 96 }} onBlur={e => e.target.value !== s.at_time && patch({ at_time: e.target.value })} aria-label="Time" />
        <button className="btn ghost sm" onClick={() => patch({ active: !s.active })}>{s.active ? 'Pause' : 'Resume'}</button>
        <button className="btn ghost sm" onClick={now} disabled={busy}>{busy ? 'Writing…' : 'Send now'}</button>
        <button className="btn ghost sm" onClick={del}>Stop</button>
      </div>
    </div>
  );
}

function NewSchedule({ types, onDone }: { types: any[]; onDone: () => void }) {
  const ok = types.filter(t => t.allowed);
  const [type, setType] = useState(ok[0]?.key ?? '');
  const ty = ok.find(t => t.key === type);
  const [cadence, setCadence] = useState(ty?.cadence ?? 'weekdays'), [at, setAt] = useState(ty?.at ?? '06:00'), [dow, setDow] = useState(1);
  const [custs, setCusts] = useState<any[]>([]), [cust, setCust] = useState(''), [contacts, setContacts] = useState<any[]>([]), [to, setTo] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (ty) { setCadence(ty.cadence); setAt(ty.at); setDow(ty.dow ?? 1); } }, [type]);
  useEffect(() => { if (type === 'weekly_customer' && !custs.length) api('/api/ops/customers').then(r => setCusts(r.customers)).catch(() => {}); }, [type]);
  useEffect(() => { setContacts([]); setTo([]); if (cust) api(`/api/ops/customers/${encodeURIComponent(cust)}`).then(r => setContacts((r.contacts ?? []).filter((c: any) => c.email))).catch(() => {}); }, [cust]);
  async function save() { setBusy(true); try { await api('/api/ops/reports/schedules', { method: 'POST', json: { type, cadence, at_time: at, dow, customer_id: cust || undefined, recipients: to } }); toast('Scheduled'); onDone(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  return (
    <div className="sheet" style={{ marginBottom: 14 }}>
      <div className="sheet-h"><h2>New report</h2><button className="x" onClick={onDone} aria-label="Close">×</button></div>
      <div className="sheet-b stack">
        <div className="stack" style={{ gap: 6 }}>{ok.map(t => <label key={t.key} className="row small" style={{ alignItems: 'start', gap: 8, cursor: 'pointer' }}><input type="radio" name="rtype" checked={type === t.key} onChange={() => setType(t.key)} /><span><b>{t.label}</b><div className="tiny mute">{t.blurb}</div></span></label>)}</div>
        {type === 'weekly_customer' && <div className="grid g2" style={{ gap: 10 }}>
          <label className="field"><span className="small">Customer</span><select className="input" value={cust} onChange={e => setCust(e.target.value)}><option value="">Pick…</option>{custs.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <div className="field"><span className="small">Send to</span>{!cust ? <span className="tiny mute">Pick the customer first.</span> : !contacts.length ? <span className="tiny mute">No contacts with an email on file.</span> : contacts.map(c => <label key={c.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={to.includes(c.email.toLowerCase())} onChange={e => setTo(e.target.checked ? [...to, c.email.toLowerCase()] : to.filter(x => x !== c.email.toLowerCase()))} />{c.name} <span className="mute">{c.email}</span></label>)}</div>
        </div>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select className="input sm" value={cadence} onChange={e => setCadence(e.target.value)}>{Object.entries(CAD).filter(([k]) => k !== 'period_end' || type === 'payroll_period').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {cadence === 'weekly' && <select className="input sm" value={dow} onChange={e => setDow(Number(e.target.value))}>{DOW.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>}
          <span className="small">at</span><input className="input sm mono" type="time" value={at} onChange={e => setAt(e.target.value)} style={{ width: 100 }} />
          <span className="sp" /><button className="btn" onClick={save} disabled={busy || !type}>{busy ? 'Saving…' : 'Schedule'}</button>
        </div>
        {type === 'weekly_customer' && <p className="tiny mute" style={{ margin: 0 }}>An owner reviews the first report before the customer gets it, and can then let later ones send on their own.</p>}
      </div>
    </div>
  );
}

function RunView({ id, canApprove, onClose, onDone }: { id: string; canApprove: boolean; onClose: () => void; onDone: () => void }) {
  const [r, setR] = useState<any>(null); const [auto, setAuto] = useState(false); const [busy, setBusy] = useState(false);
  useEffect(() => { api(`/api/ops/reports/runs/${id}`).then(setR).catch(e => { toast(e.message); onClose(); }); }, [id]);
  async function act(kind: 'approve' | 'decline') { setBusy(true); try { await api(`/api/ops/reports/runs/${id}/${kind}`, { method: 'POST', json: { auto_send: auto } }); toast(kind === 'approve' ? 'Sent to the customer' : 'Not sent'); onDone(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 720, width: '100%' }}>
        <div className="sheet-h"><h2>{r?.title ?? 'Report'}</h2><button className="x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="sheet-b" style={{ maxHeight: '70vh', overflow: 'auto' }}>
          {!r ? <Skeleton rows={6} /> : <>
            <div className="tiny mute" style={{ marginBottom: 8 }}>To {r.recipients.map((x: any) => `${x.email}${x.delivered === 'outbox' ? ' (in-app copy)' : ''}`).join(', ')}</div>
            <iframe title="Report" srcDoc={r.html} sandbox="allow-popups allow-popups-to-escape-sandbox" style={{ width: '100%', height: 480, border: '1px solid var(--rule)', borderRadius: 8, background: '#f4f1ea' }} />
          </>}
        </div>
        {r?.status === 'awaiting_approval' && canApprove && <div className="sheet-b row" style={{ borderTop: '1px solid var(--rule)', gap: 10, flexWrap: 'wrap' }}>
          <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} />Send future ones without review</label>
          <span className="sp" /><button className="btn ghost" onClick={() => act('decline')} disabled={busy}>Don't send</button><button className="btn" onClick={() => act('approve')} disabled={busy}>{busy ? 'Sending…' : 'Approve and send'}</button>
        </div>}
      </div>
    </div>
  );
}
