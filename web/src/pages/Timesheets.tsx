// Timesheets: each day drafted from the board, the field ticket and journey check-ins; the crew confirms it on
// the phone, the office approves, and the pay period exports to payroll with Alberta overtime worked out.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useRoute, toast, Skeleton } from '../ui';
import { useMeta, dayLabel, addDays } from '../ops';

const KIND: Record<string, string> = { work: 'On the job', travel: 'Travel', standby: 'Standby', shop: 'Shop / yard', training: 'Training' };
const ST: Record<string, [string, string]> = { draft: ['Not submitted', ''], submitted: ['Submitted', 'amber'], approved: ['Approved', 'green'], exported: ['Paid / exported', 'blue'] };
const h = (n: number) => (Math.round(n * 100) / 100).toString();
const short = (d: string) => dayLabel(d, { weekday: 'short', month: 'short', day: 'numeric' });
const money = (n: number) => `$${n.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const days = (start: string, len: number) => Array.from({ length: len }, (_, i) => addDays(start, i));

// ---------------- one day ----------------
export function DayEditor({ person, date, onDone, compact }: { person?: string; date: string; onDone?: () => void; compact?: boolean }) {
  const { meta } = useMeta(); const { go } = useRoute();
  const [d, setD] = useState<any>(null); const [f, setF] = useState<any>(null); const [busy, setBusy] = useState('');
  const pid = person ?? meta?.personId;
  const load = () => api(`/api/ops/timesheets/day/${pid}/${date}`).then(x => { setD(x); setF(x.sheet ? { start_at: x.sheet.start_at, end_at: x.sheet.end_at, break_min: x.sheet.break_min, loa: !!x.sheet.loa, notes: x.sheet.notes, lines: x.sheet.lines.map((l: any) => ({ ...l })) } : null); }).catch(e => toast(e.message));
  useEffect(() => { if (pid) load(); }, [pid, date]);
  if (!pid) return <div className="sheet empty">Your sign-in isn’t linked to an employee record yet. Ask the office to link it (Settings → Team).</div>;
  if (!d) return <Skeleton rows={6} />;
  const s = d.sheet;
  const span = f?.start_at && f?.end_at ? Math.max(0, (Date.parse(f.end_at + ':00Z') - Date.parse(f.start_at + ':00Z')) / 3600_000) : 0;
  const paid = Math.round(Math.max(0, span - (Number(f?.break_min) || 0) / 60) * 4) / 4;
  const alloc = (f?.lines ?? []).reduce((n: number, l: any) => n + (Number(l.hours) || 0), 0);
  const locked = s && (s.status === 'exported' || (s.status === 'approved' && !d.can_approve));
  async function save(extra: any = {}) {
    setBusy(extra.submit ? 'submit' : 'save');
    try { await api(`/api/ops/timesheets/${s.id}`, { method: 'PUT', json: { ...f, ...extra } }); toast(extra.submit ? 'Submitted. The office will approve it.' : 'Saved.'); await load(); onDone?.(); }
    catch (e: any) { toast(e.message); } finally { setBusy(''); }
  }
  async function act(path: string, json: any, msg: string) { setBusy(path); try { await api(path, { method: 'POST', json }); toast(msg); await load(); onDone?.(); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  return (
    <div className={`ts-day ${compact ? 'compact' : ''}`}>
      {!compact && <div className="head"><div><div className="eyebrow">{d.mine ? 'My time' : d.person.name}</div><h1>{dayLabel(date)}</h1>{d.holiday && <p><span className="pill amber">{d.holiday}: general holiday</span></p>}</div>{s && <span className={`pill ${ST[s.status][1]}`}>{ST[s.status][0]}</span>}</div>}
      {!s ? (
        <div className="sheet empty">Nothing on the board for {d.mine ? 'you' : d.person.name} that day. {date <= (meta?.today ?? '') && <button className="btn sm" onClick={async () => { await api('/api/ops/timesheets/new', { method: 'POST', json: { person_id: pid, date } }); load(); onDone?.(); }}>Add a shop / training day</button>}</div>
      ) : (<>
        {s.flags.length > 0 && <div className="stack" style={{ gap: 6, marginBottom: 10 }}>{s.flags.map((x: string) => <div key={x} className="cf warn"><i>!</i>{x}</div>)}</div>}
        <div className="sheet">
          <div className="sheet-h"><div><h2>Hours</h2><div className="tiny mute">{s.source === 'auto' ? 'Filled in from the board, field ticket and check-ins. Fix anything that’s off.' : s.source === 'crew' ? 'Changed by the crew' : 'Changed by the office'}</div></div><div className="ts-paid"><b>{h(paid)}</b> h paid</div></div>
          <div className="sheet-b stack">
            <div className="grid g3" style={{ gap: 10 }}>
              <div className="field"><label>Start</label><input className="input" type="time" step={900} disabled={locked} value={f.start_at.slice(11, 16)} onChange={e => e.target.value && setF({ ...f, start_at: `${date}T${e.target.value}` })} /></div>
              <div className="field"><label>Finish</label><input className="input" type="time" step={900} disabled={locked} value={f.end_at.slice(11, 16)} onChange={e => { if (!e.target.value) return; const next = e.target.value <= f.start_at.slice(11, 16); setF({ ...f, end_at: `${next ? addDays(date, 1) : date}T${e.target.value}` }); }} />{f.end_at.slice(0, 10) > date && <div className="tiny mute">next day</div>}</div>
              <div className="field"><label>Unpaid break (min)</label><input className="input" inputMode="numeric" disabled={locked} value={f.break_min} onChange={e => setF({ ...f, break_min: e.target.value.replace(/\D/g, '') })} /></div>
            </div>
            <label className="row small ts-loa"><input type="checkbox" disabled={locked} checked={f.loa} onChange={e => setF({ ...f, loa: e.target.checked })} /> Stayed out of town (living-out allowance){d.pay.loaRate ? ` · ${money(d.pay.loaRate)}` : ''}</label>
          </div>
        </div>
        <div className="sheet">
          <div className="sheet-h"><div><h2>Where the time went</h2><div className="tiny mute">Hours per job and truck, for job costing.</div></div><span className={`pill ${Math.abs(alloc - paid) > 0.5 ? 'amber' : ''}`}>{h(alloc)} of {h(paid)} h</span></div>
          <div className="sheet-b stack" style={{ gap: 8 }}>
            {f.lines.map((l: any, i: number) => (
              <div key={i} className="ts-line">
                <select className="select sm" disabled={locked} value={l.kind} onChange={e => setF({ ...f, lines: f.lines.map((x: any, j: number) => j === i ? { ...x, kind: e.target.value } : x) })}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                <select className="select sm" disabled={locked} value={l.job_id ?? ''} onChange={e => setF({ ...f, lines: f.lines.map((x: any, j: number) => j === i ? { ...x, job_id: e.target.value || null } : x) })}><option value="">No job</option>{[...d.jobs, ...(l.job_id && !d.jobs.some((j: any) => j.id === l.job_id) ? [{ id: l.job_id, number: l.job_number ?? l.job_id, customer: '' }] : [])].map((j: any) => <option key={j.id} value={j.id}>{j.number} {j.customer}</option>)}</select>
                <input className="input sm num" inputMode="decimal" disabled={locked} value={l.hours} onChange={e => setF({ ...f, lines: f.lines.map((x: any, j: number) => j === i ? { ...x, hours: e.target.value } : x) })} aria-label="Hours" />
                {!locked && <button className="x" aria-label="Remove" onClick={() => setF({ ...f, lines: f.lines.filter((_: any, j: number) => j !== i) })}>×</button>}
                {l.note && <div className="tiny mute ts-note">{l.note}</div>}
              </div>
            ))}
            {!locked && <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setF({ ...f, lines: [...f.lines, { kind: 'work', job_id: null, hours: Math.max(0, Math.round((paid - alloc) * 4) / 4), note: '' }] })}>+ Add a line</button>}
          </div>
        </div>
        <div className="sheet"><div className="sheet-b"><div className="field"><label>Notes for the office</label><textarea className="input" rows={2} disabled={locked} value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} placeholder="e.g. waited 2 h at the gate for the permit" /></div></div></div>
        <div className="flha-f ts-acts">
          {!compact && <button className="btn ghost" onClick={() => (d.mine ? go('/time') : history.back())}>Back</button>}
          {s.source !== 'auto' && ['draft', 'submitted'].includes(s.status) && <button className="btn ghost sm" disabled={!!busy} onClick={() => act(`/api/ops/timesheets/${s.id}/redraft`, {}, 'Rebuilt from the board.')}>Rebuild from board</button>}
          <span className="sp" />
          {!locked && <button className="btn ghost" disabled={!!busy} onClick={() => save()}>{busy === 'save' ? 'Saving…' : 'Save'}</button>}
          {s.status === 'draft' && d.mine && <button className="btn" disabled={!!busy} onClick={() => save({ submit: true })}>{busy === 'submit' ? 'Sending…' : 'Submit day'}</button>}
          {d.can_approve && ['draft', 'submitted'].includes(s.status) && <button className="btn" disabled={!!busy} onClick={async () => { await save(); await act('/api/ops/timesheets/approve', { ids: [s.id] }, 'Approved.'); }}>Approve</button>}
          {d.can_approve && ['submitted', 'approved'].includes(s.status) && !d.mine && <button className="btn ghost" disabled={!!busy} onClick={() => { const note = prompt('What needs fixing? (sent back to the crew)'); if (note) act(`/api/ops/timesheets/${s.id}/reject`, { note }, 'Sent back.'); }}>Send back</button>}
        </div>
      </>)}
    </div>
  );
}

// ---------------- crew: my pay period ----------------
export function MyTime() {
  const { meta } = useMeta(); const { go } = useRoute();
  const [date, setDate] = useState(meta?.today ?? ''); const [d, setD] = useState<any>(null); const [err, setErr] = useState('');
  const load = () => api(`/api/ops/timesheets/period?mine=1&date=${date}`).then(x => { setD(x); setErr(''); }).catch(e => setErr(e.message));
  useEffect(() => { if (date) load(); }, [date]);
  if (err) return <div className="sheet empty">{err}</div>;
  if (!d) return <Skeleton rows={8} />;
  const me = d.people[0]; const list = days(d.period.start, d.period.len).filter(x => x <= d.today).reverse();
  const drafts = list.map(x => me?.days[x]).filter((x: any) => x && x.status === 'draft');
  return (
    <>
      <div className="bhead"><h1>My time</h1><div className="datenav"><button onClick={() => setDate(d.prev)}>‹</button><span className="lbl">{short(d.period.start)} – {short(d.period.end)}</span><button disabled={d.next > d.today} onClick={() => setDate(d.next)}>›</button></div></div>
      <div className="grid g4 ts-kpis">
        <div className="sheet stat"><div className="eyebrow">Hours this period</div><div className="v">{h(me?.total ?? 0)}</div><div className="d">{me?.worked ?? 0} days</div></div>
        <div className="sheet stat"><div className="eyebrow">Regular</div><div className="v">{h(me?.regular ?? 0)}</div></div>
        <div className="sheet stat"><div className="eyebrow">Overtime</div><div className="v">{h(me?.ot ?? 0)}</div><div className="d">over {d.pay.otDaily} h/day or {d.pay.otWeekly} h/week</div></div>
        <div className="sheet stat"><div className="eyebrow">LOA days</div><div className="v">{me?.loa ?? 0}</div></div>
      </div>
      {drafts.length > 0 && <div className="banner place"><span><b>{drafts.length}</b> day{drafts.length > 1 ? 's' : ''} to check and submit</span><span className="sp" /><button className="btn sm light" onClick={async () => { try { const r = await api('/api/ops/timesheets/submit', { method: 'POST', json: { ids: drafts.map((x: any) => x.id) } }); toast(`${r.submitted} day${r.submitted === 1 ? '' : 's'} submitted.`); load(); } catch (e: any) { toast(e.message); } }}>Submit all as shown</button></div>}
      <div className="sheet">
        {list.map(x => { const s = me?.days[x]; const hol = d.holidays.find((y: any) => y.date === x); return (
          <button key={x} className="ts-row" onClick={() => go(`/time/${x}`)}>
            <div><b>{short(x)}</b>{x === d.today && <span className="tiny mute"> · today</span>}{hol && <div className="tiny" style={{ color: 'var(--amber)' }}>{hol.name}</div>}{s?.flags.length > 0 && <div className="tiny" style={{ color: 'var(--amber)' }}>{s.flags[0]}</div>}</div>
            <span className="sp" />
            {s ? <><b className="ts-h">{h(s.hours)} h</b>{s.loa && <span className="pill">LOA</span>}<span className={`pill ${ST[s.status][1]}`}>{ST[s.status][0]}</span></> : <span className="tiny mute">Off</span>}
          </button>
        ); })}
      </div>
    </>
  );
}

// ---------------- office: the pay period ----------------
export default function Timesheets() {
  const { meta } = useMeta();
  const [date, setDate] = useState(meta?.today ?? ''); const [d, setD] = useState<any>(null);
  const [open, setOpen] = useState<{ person: string; date: string; name: string } | null>(null);
  const [panel, setPanel] = useState<'' | 'rates' | 'settings' | 'export'>(''); const [busy, setBusy] = useState('');
  const load = () => api(`/api/ops/timesheets/period?date=${date}`).then(setD).catch(e => toast(e.message));
  useEffect(() => { if (date) load(); }, [date]);
  if (!meta) return null;
  if (!d) return <Skeleton rows={10} />;
  const cols = days(d.period.start, d.period.len);
  const rows = d.people.filter((r: any) => r.total > 0 || Object.keys(r.days).length);
  const all: any[] = rows.flatMap((r: any) => Object.values(r.days) as any[]);
  const clean = all.filter(x => ['draft', 'submitted'].includes(x.status) && !x.flags.length);
  const flagged = all.filter(x => ['draft', 'submitted'].includes(x.status) && x.flags.length);
  const tot = rows.reduce((a: any, r: any) => ({ total: a.total + r.total, ot: a.ot + r.ot, loa: a.loa + r.loa, gross: a.gross + (r.gross ?? 0), unrated: a.unrated + (r.total && r.rate == null ? 1 : 0) }), { total: 0, ot: 0, loa: 0, gross: 0, unrated: 0 });
  const over = d.period.end < d.today; const unapproved = all.filter(x => ['draft', 'submitted'].includes(x.status)).length;
  async function approve(ids: string[]) { setBusy('approve'); try { const r = await api('/api/ops/timesheets/approve', { method: 'POST', json: { ids } }); toast(`${r.approved} day${r.approved === 1 ? '' : 's'} approved.`); load(); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  return (
    <>
      <div className="head">
        <div><h1>Timesheets</h1><p>Each day is filled in from the board, the field ticket and check-ins. Crews confirm on their phone; you approve and export to payroll. Overtime: over {d.pay.otDaily} h a day or {d.pay.otWeekly} h a week, whichever is more.</p></div>
        <div className="row" style={{ flexWrap: 'wrap' }}>{d.can_payroll && <><button className="btn ghost sm" onClick={() => setPanel('rates')}>Pay rates</button><button className="btn ghost sm" onClick={() => setPanel('settings')}>Pay settings</button><button className="btn sm" onClick={() => setPanel('export')}>Export payroll</button></>}</div>
      </div>
      <div className="filters">
        <div className="datenav"><button onClick={() => setDate(d.prev)}>‹</button><span className="lbl">{short(d.period.start)} – {short(d.period.end)}{d.period.start <= d.today && d.period.end >= d.today ? ' · current' : ''}</span><button onClick={() => setDate(d.next)}>›</button></div>
        <span className="sp" />
        {flagged.length > 0 && <span className="small mute">{flagged.length} flagged day{flagged.length > 1 ? 's' : ''} to look at</span>}
        {clean.length > 0 && <button className="btn sm" disabled={!!busy} onClick={() => approve(clean.map(x => x.id))}>{busy === 'approve' ? 'Approving…' : `Approve ${clean.length} clean day${clean.length > 1 ? 's' : ''}`}</button>}
      </div>
      <div className="grid g4" style={{ marginBottom: 14 }}>
        <div className="sheet stat"><div className="eyebrow">Hours</div><div className="v">{h(tot.total)}</div><div className="d">{rows.filter((r: any) => r.total).length} people</div></div>
        <div className="sheet stat"><div className="eyebrow">Overtime</div><div className="v">{h(tot.ot)}</div><div className="d">{tot.total ? Math.round(tot.ot / tot.total * 100) : 0}% of hours</div></div>
        <div className="sheet stat"><div className="eyebrow">LOA days</div><div className="v">{tot.loa}</div><div className="d">{d.pay.loaRate ? money(tot.loa * d.pay.loaRate) : 'set a rate in pay settings'}</div></div>
        {d.can_payroll ? <div className="sheet stat"><div className="eyebrow">Gross pay estimate</div><div className="v">{money(tot.gross)}</div><div className="d">{tot.unrated ? `${tot.unrated} without a pay rate` : 'incl. overtime and LOA'}</div></div> : <div className="sheet stat"><div className="eyebrow">Waiting on you</div><div className="v">{unapproved}</div><div className="d">days not approved</div></div>}
      </div>
      {over && unapproved > 0 && <div className="banner sample"><span>This pay period is over and <b>{unapproved}</b> day{unapproved > 1 ? 's aren’t' : ' isn’t'} approved yet.</span></div>}
      <div className="sheet scroll-x">
        <table className="log ts-grid">
          <thead><tr><th>Person</th>{cols.map(c => { const hol = d.holidays.find((y: any) => y.date === c); return <th key={c} className={`n ${c === d.today ? 'today' : ''} ${hol ? 'hol' : ''}`} title={hol?.name}>{dayLabel(c, { weekday: 'narrow' })}<div>{c.slice(8)}</div></th>; })}<th className="n">Reg</th><th className="n">OT</th><th className="n">LOA</th>{d.can_payroll && <th className="n">Gross</th>}</tr></thead>
          <tbody>{rows.length === 0 ? <tr><td colSpan={cols.length + 5} className="empty">No hours in this period yet.</td></tr> : rows.map((r: any) => (
            <tr key={r.person_id}>
              <td><b data-peek={`person:${r.person_id}`}>{r.name}</b><div className="tiny mute">{r.status.submitted ? `${r.status.submitted} submitted` : ''}{r.status.draft ? `${r.status.submitted ? ' · ' : ''}${r.status.draft} not submitted` : ''}{!r.status.submitted && !r.status.draft && r.total ? (r.status.exported ? 'Exported' : 'All approved') : ''}</div></td>
              {cols.map(c => { const x = r.days[c]; return <td key={c} className={`n ts-cell ${x ? `st-${x.status}` : ''} ${x?.flags.length ? 'flag' : ''} ${c > d.today ? 'future' : ''}`} onClick={() => c <= d.today && setOpen({ person: r.person_id, date: c, name: r.name })} title={x?.flags.join('\n')}>{x ? <>{h(x.hours)}{x.loa && <i className="loa" />}</> : c <= d.today ? <span className="faint">·</span> : ''}</td>; })}
              <td className="n">{h(r.regular)}</td><td className="n">{r.ot ? <b>{h(r.ot)}</b> : '0'}</td><td className="n">{r.loa || ''}</td>{d.can_payroll && <td className="n">{r.gross != null ? money(r.gross) : <span className="faint">no rate</span>}</td>}
            </tr>
          ))}</tbody>
        </table>
        <div className="sheet-b tiny mute ts-legend"><span className="ts-key st-draft" />Not submitted <span className="ts-key st-submitted" />Submitted <span className="ts-key st-approved" />Approved <span className="ts-key st-exported" />Exported <span className="ts-key flag" />Needs a look <span className="ts-key"><i className="loa" /></span>LOA{d.holidays.length > 0 && <> · General holiday{d.holidays.length > 1 ? 's' : ''}: {d.holidays.map((x: any) => `${x.name} (${short(x.date)})`).join(', ')}</>}</div>
      </div>
      {open && <><div className="panel-back" onClick={() => setOpen(null)} /><div className="panel wide" role="dialog" aria-label="Timesheet day"><div className="panel-h"><div><div className="eyebrow">{open.name}</div><h2>{dayLabel(open.date)}</h2></div><button className="x" onClick={() => setOpen(null)}>×</button></div><div className="panel-b"><DayEditor key={open.person + open.date} person={open.person} date={open.date} compact onDone={load} /></div></div></>}
      {panel === 'rates' && <Rates onClose={() => { setPanel(''); load(); }} />}
      {panel === 'settings' && <PaySettings pay={d.pay} onClose={() => { setPanel(''); load(); }} />}
      {panel === 'export' && <ExportPanel d={d} unapproved={unapproved} onClose={() => { setPanel(''); load(); }} />}
    </>
  );
}

function Panel({ title, sub, onClose, children }: { title: string; sub?: string; onClose: () => void; children: any }) {
  return <><div className="panel-back" onClick={onClose} /><div className="panel" role="dialog" aria-label={title}><div className="panel-h"><div><h2>{title}</h2>{sub && <div className="tiny mute">{sub}</div>}</div><button className="x" onClick={onClose}>×</button></div>{children}</div></>;
}
function Rates({ onClose }: { onClose: () => void }) {
  const [r, setR] = useState<any[] | null>(null);
  useEffect(() => { api('/api/ops/timesheets/rates').then(x => setR(x.rates)).catch(e => toast(e.message)); }, []);
  async function save(p: any) { try { await api(`/api/ops/timesheets/rates/${p.person_id}`, { method: 'PUT', json: { rate: p.rate, employee_no: p.employee_no } }); toast(`${p.name} saved.`); } catch (e: any) { toast(e.message); } }
  return <Panel title="Pay rates" sub="Hourly rates and payroll employee numbers. Only owners and the office can see these." onClose={onClose}><div className="panel-b">{!r ? <Skeleton rows={6} /> : <table className="log dense"><thead><tr><th>Person</th><th>Employee #</th><th className="n">$/h</th></tr></thead><tbody>{r.map((p, i) => <tr key={p.person_id}><td>{p.name}<div className="tiny mute">{p.position}</div></td><td><input className="input sm" style={{ width: 90 }} value={p.employee_no} onChange={e => setR(r.map((x, j) => j === i ? { ...x, employee_no: e.target.value } : x))} onBlur={() => save(r[i])} /></td><td className="n"><input className="input sm num" style={{ width: 80 }} inputMode="decimal" value={p.rate ?? ''} onChange={e => setR(r.map((x, j) => j === i ? { ...x, rate: e.target.value } : x))} onBlur={() => save(r[i])} /></td></tr>)}</tbody></table>}</div></Panel>;
}
function PaySettings({ pay, onClose }: { pay: any; onClose: () => void }) {
  const [p, setP] = useState({ ...pay }); const set = (k: string, v: any) => setP({ ...p, [k]: v });
  const N = (k: string, label: string, hint?: string) => <div className="field"><label>{label}</label><input className="input" inputMode="decimal" value={p[k]} onChange={e => set(k, e.target.value)} />{hint && <div className="tiny mute">{hint}</div>}</div>;
  return <Panel title="Pay settings" onClose={onClose}><div className="panel-b stack">
    <div className="field"><label>Pay period</label><div className="seg">{['weekly', 'biweekly'].map(k => <button key={k} className={p.period === k ? 'on' : ''} onClick={() => set('period', k)}>{k === 'weekly' ? 'Weekly' : 'Every two weeks'}</button>)}</div></div>
    <div className="field"><label>A pay period starts on</label><input className="input" type="date" value={p.anchor} onChange={e => set('anchor', e.target.value)} /><div className="tiny mute">Any past period start. Weeks for overtime run from this weekday.</div></div>
    <div className="grid g2" style={{ gap: 10 }}>{N('otDaily', 'Overtime after (hours a day)', 'Alberta standard: 8')}{N('otWeekly', 'Overtime after (hours a week)', 'Alberta standard: 44')}{N('otRate', 'Overtime rate', '1.5 = time and a half')}{N('loaRate', 'Living-out allowance ($ a day)')}{N('breakAfter', 'Break expected after (hours)')}{N('breakMin', 'Default unpaid break (min)')}</div>
    <div className="tiny mute">Some industries and averaging agreements have different overtime rules. Set these to match yours; general holiday pay eligibility is still checked by payroll.</div>
  </div><div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" onClick={async () => { try { await api('/api/ops/timesheets/settings', { method: 'PATCH', json: p }); toast('Saved.'); onClose(); } catch (e: any) { toast(e.message); } }}>Save</button></div></Panel>;
}
function ExportPanel({ d, unapproved, onClose }: { d: any; unapproved: number; onClose: () => void }) {
  const [ex, setEx] = useState<any[] | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { api('/api/ops/timesheets/exports').then(x => setEx(x.exports)).catch(() => setEx([])); }, []);
  const over = d.period.end < d.today; const done = ex?.some(x => x.period_start === d.period.start);
  return <Panel title="Export payroll" sub={`${short(d.period.start)} – ${short(d.period.end)}`} onClose={onClose}><div className="panel-b stack">
    {unapproved > 0 && <div className="cf warn"><i>!</i>{unapproved} day{unapproved > 1 ? 's' : ''} in this period {unapproved > 1 ? 'aren’t' : 'isn’t'} approved. The files include them, marked as unapproved.</div>}
    <a className="btn" href={`/api/ops/timesheets/export.csv?start=${d.period.start}&format=summary`}>Payroll summary (CSV)</a>
    <div className="tiny mute">One row per person: employee number, regular, overtime, general holiday hours, LOA days and amount, gross estimate. Works for entering into any payroll service.</div>
    <a className="btn ghost" href={`/api/ops/timesheets/export.csv?start=${d.period.start}&format=daily`}>Hours by day and job (CSV)</a>
    <div className="tiny mute">Every day, start and finish, break, and hours per job and truck. For records and job costing.</div>
    <div style={{ borderTop: '1px solid var(--rule)', paddingTop: 12 }}>{done ? <div className="cf ok"><i>✓</i>This period was closed and exported.</div> : over ? <button className="btn ghost" disabled={busy} onClick={async () => { setBusy(true); try { await api('/api/ops/timesheets/lock', { method: 'POST', json: { start: d.period.start } }); toast('Pay period closed. Approved days are locked.'); onClose(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }}>Close the period (lock approved days)</button> : <div className="tiny mute">You can close the period once it’s over.</div>}</div>
    {ex && ex.length > 0 && <div><div className="eyebrow" style={{ marginBottom: 6 }}>Past exports</div>{ex.map(x => <div key={x.id} className="row small"><span>{short(x.period_start)} – {short(x.period_end)}</span><span className="sp" /><span className="mute">{x.people} people · {x.created_by}</span></div>)}</div>}
  </div></Panel>;
}
