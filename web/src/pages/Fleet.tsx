// Fleet: a week of availability at a glance, the unit list, and each unit's page.
import { useEffect, useState } from 'react';
import { api, fmtInt } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, addDays, dayLabel, typeLabel, plural, daysFrom, hm, UNIT_STATUS } from '../ops';
import { Timeline, KV, Expiry, SampleTag } from '../entity';
import { Comments } from './Team';

interface Seg { id: string; kind: string; s: number; e: number; label: string; job: string | null }
interface DayCell { date: string; state: string; reason: string; booked: number; segs: Seg[] }
interface AUnit { id: string; unit_no: string; type: string; yard: string; yard_id: string; make: string; model: string; status: string; status_note: string; sample: number; service_due_date: string | null; days: DayCell[] }
interface Avail { from: string; days: number; dates: string[]; workday: { start: number; end: number }; types: any[]; units: AUnit[]; summary: { date: string; free: number; partial: number; full: number; down: number; total: number; jobs: number; unitsNeeded: number; unitsBooked: number; peopleOff: number }[] }

const STATE_TEXT: Record<string, string> = { free: 'Free', partial: 'Part day', full: 'Booked', shop: 'Shop', service: 'Service due', oos: 'Out of service', blocked: 'Blocked' };

export default function Fleet() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [tab, setTab] = useState<'week' | 'list'>(new URLSearchParams(location.search).get('tab') === 'list' ? 'list' : 'week');
  const [from, setFrom] = useState(meta?.today ?? '');
  const [a, setA] = useState<Avail | null>(null);
  const [list, setList] = useState<any[] | null>(null);
  const [type, setType] = useState('');
  const [yard, setYard] = useState('');
  const [freeOn, setFreeOn] = useState('');
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (tab === 'week') { setA(null); api<Avail>(`/api/ops/availability?from=${from}&days=7`).then(setA).catch(e => toast(e.message)); } }, [tab, from]);
  useEffect(() => { if (tab === 'list') api('/api/ops/units').then(d => setList(d.units)); }, [tab]);
  if (!meta) return null;
  const types = meta.types;
  const units = (a?.units ?? []).filter(u => (!type || u.type === type) && (!yard || u.yard_id === yard) && (!freeOn || ['free', 'partial'].includes(u.days.find(d => d.date === freeOn)?.state ?? '')));
  const groups = types.map(t => ({ t, units: units.filter(u => u.type === t.code) })).filter(g => g.units.length);
  const present = new Set((a?.units ?? list ?? []).map((u: any) => u.type));

  return (
    <>
      <div className="head">
        <div><h1>Fleet</h1><div className="tiny mute">Live engine hours and fault codes from your telematics: <Link to="/stock?tab=next">coming next</Link></div></div>
        <div className="row wrap">
          <div className="seg"><button className={tab === 'week' ? 'on' : ''} onClick={() => setTab('week')}>Availability</button><button className={tab === 'list' ? 'on' : ''} onClick={() => setTab('list')}>List</button></div>
          {can(meta, 'import') && <Link to="/import?kind=units" className="btn ghost sm">Import fleet</Link>}
          {can(meta, 'fleet.write') && <button className="btn sm" onClick={() => setAdding(true)}>+ Unit</button>}
        </div>
      </div>

      {tab === 'week' && <>
        <div className="row wrap" style={{ marginBottom: 10 }}>
          <div className="datenav">
            <button onClick={() => setFrom(addDays(from, -7))} aria-label="Previous week">‹</button>
            <span className="lbl">{dayLabel(from, { month: 'short', day: 'numeric' })} – {dayLabel(addDays(from, 6), { month: 'short', day: 'numeric' })}</span>
            <button onClick={() => setFrom(addDays(from, 7))} aria-label="Next week">›</button>
          </div>
          {from !== meta.today && <button className="btn ghost sm" onClick={() => setFrom(meta.today)}>This week</button>}
          <span className="sp" />
          <div className="legend-row">
            <span><i className="sw" style={{ background: '#eef5ec', border: '1px solid #cfe2cc' }} />Free</span>
            <span><i className="sw" style={{ background: 'var(--ink)' }} />Booked hours</span>
            <span><i className="sw" style={{ background: '#e3b766' }} />Shop / service</span>
            <span><i className="sw" style={{ background: 'var(--red-bg)', border: '1px solid #ecc8bd' }} />Out of service</span>
          </div>
        </div>
        <div className="daycards">
          {(a?.summary ?? Array.from({ length: 7 }, (_, i) => ({ date: addDays(from, i) } as any))).map(s => (
            <button key={s.date} className={`daycard ${s.date === meta.today ? 'today' : ''}`} onClick={() => go(`/board?d=${s.date}`)} title="Open this day on the board">
              <div className="d">{dayLabel(s.date, { weekday: 'short', month: 'short', day: 'numeric' })}</div>
              {s.total != null ? <>
                <div className="n">{s.free}<small>of {s.total} free</small></div>
                <div className="stackbar"><i style={{ width: `${(s.free / s.total) * 100}%`, background: '#9cc59f' }} /><i style={{ width: `${(s.partial / s.total) * 100}%`, background: '#b7ae9a' }} /><i style={{ width: `${(s.full / s.total) * 100}%`, background: 'var(--ink)' }} /><i style={{ width: `${(s.down / s.total) * 100}%`, background: '#e3b766' }} /></div>
                <div className="tiny mute">{s.unitsBooked}/{s.unitsNeeded} units booked · {plural(s.jobs, 'job')}{s.down ? ` · ${s.down} down` : ''}</div>
              </> : <div className="skeleton" style={{ marginTop: 10, height: 30 }} />}
            </button>
          ))}
        </div>
        <div className="filters scroll-m">
          <button className={`fchip ${!type ? 'on' : ''}`} onClick={() => setType('')}>All types</button>
          {types.filter(t => present.has(t.code)).map(t => <button key={t.code} className={`fchip ${type === t.code ? 'on' : ''}`} onClick={() => setType(type === t.code ? '' : t.code)}>{t.label}</button>)}
          <span className="sp" />
          {meta.yards.length > 1 && <select className="select sm" style={{ width: 'auto' }} value={yard} onChange={e => setYard(e.target.value)}><option value="">All yards</option>{meta.yards.map(y => <option key={y.id} value={y.id}>{y.name}</option>)}</select>}
          <select className="select sm" style={{ width: 'auto' }} value={freeOn} onChange={e => setFreeOn(e.target.value)}><option value="">Any availability</option>{(a?.dates ?? []).map(d => <option key={d} value={d}>Free on {dayLabel(d, { weekday: 'short', day: 'numeric' })}</option>)}</select>
        </div>
        <div className="wk">
          {!a ? <Skeleton rows={12} /> : (
            <table>
              <thead><tr><th className="ucol">Unit</th>{a.dates.map(d => <th key={d} className={`dcol ${d === meta.today ? 'today' : ''}`}>{dayLabel(d, { weekday: 'short', day: 'numeric' })}</th>)}</tr></thead>
              <tbody>
                {groups.map(g => [
                  <tr key={g.t.code} className="grp"><td className="ucol">{g.t.label} · {g.units.length}</td><td colSpan={7} /></tr>,
                  ...g.units.map(u => (
                    <tr key={u.id}>
                      <td className="ucol">
                        <div className="row" style={{ gap: 6 }}><Link to={`/fleet/${u.id}`} className="mono" ><b>{u.unit_no}</b></Link>{u.status !== 'active' && <span className={`dot`} style={{ background: u.status === 'in_shop' ? 'var(--amber)' : 'var(--red)' }} title={UNIT_STATUS[u.status]?.label} />}</div>
                        <div className="tiny mute" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.yard?.replace(/ yard$/, '')} · {u.make}</div>
                      </td>
                      {u.days.map(d => <td key={d.date}><Cell d={d} ws={a.workday.start} we={a.workday.end} onClick={() => go(`/board?d=${d.date}`)} /></td>)}
                    </tr>
                  )),
                ])}
              </tbody>
            </table>
          )}
          {a && groups.length === 0 && <div className="empty">No units match. {a.units.length === 0 && <Link to="/import?kind=units"><b>Import your fleet list</b></Link>}</div>}
        </div>
        <p className="tiny mute" style={{ marginTop: 8 }}>Bars show {String(a?.workday.start ?? 5).padStart(2, '0')}:00–{a?.workday.end ?? 21}:00. "Booked" means 8+ hours taken; "Part day" can still take a short job. Service due dates block a unit from that day until it's marked serviced.</p>
      </>}

      {tab === 'list' && (
        <div className="sheet scroll-x">
          {!list ? <Skeleton rows={10} /> : (
            <table className="log">
              <thead><tr><th>Unit</th><th>Type</th><th>Make / model</th><th>Yard</th><th>Status</th><th>CVIP</th><th>Next service</th><th className="n">Odometer</th></tr></thead>
              <tbody>{list.map(u => (
                <tr key={u.id} className="click" onClick={() => go(`/fleet/${u.id}`)}>
                  <td><b className="mono" data-peek={`unit:${u.id}`}>{u.unit_no}</b></td><td>{u.type_label ?? u.type}</td><td>{u.make} {u.model} <span className="mute">{u.year}</span></td><td>{u.yard?.replace(/ yard$/, '') ?? '—'}</td>
                  <td><span className={`pill ${UNIT_STATUS[u.status]?.tone ?? ''}`}>{UNIT_STATUS[u.status]?.label ?? u.status}</span></td>
                  <td><Expiry date={u.cvip_expiry} today={meta.today} /></td><td><Expiry date={u.service_due_date} today={meta.today} warnDays={7} /></td><td className="n">{u.odometer_km ? fmtInt(u.odometer_km) : '—'}</td>
                </tr>))}</tbody>
            </table>
          )}
        </div>
      )}
      {adding && <UnitForm onClose={() => setAdding(false)} onSaved={id => { setAdding(false); go(`/fleet/${id}`); }} />}
    </>
  );
}

function Cell({ d, ws, we, onClick }: { d: DayCell; ws: number; we: number; onClick: () => void }) {
  const span = we - ws;
  const tip = [STATE_TEXT[d.state], d.reason, ...d.segs.map(s => `${String(Math.floor(s.s)).padStart(2, '0')}:${String(Math.round((s.s % 1) * 60)).padStart(2, '0')}–${String(Math.floor(s.e)).padStart(2, '0')}:${String(Math.round((s.e % 1) * 60)).padStart(2, '0')} ${s.label}`)].filter(Boolean).join('\n');
  const down = ['shop', 'service', 'oos', 'blocked'].includes(d.state);
  const text = down ? (d.state === 'service' ? 'Service due' : d.state === 'shop' ? (d.segs.find(s => s.kind === 'maintenance') ? 'Shop' : 'In shop') : d.state === 'oos' ? 'Out of service' : d.reason)
    : d.state === 'free' ? 'Free' : d.segs.filter(s => s.kind === 'job').map(s => s.job).join(', ') || `${d.booked} h`;
  return (
    <button className={`cell ${d.state}`} onClick={onClick} title={tip}>
      <div className="bar">{!down && d.segs.map(s => { const a = Math.max(ws, s.s), b = Math.min(we, s.e); return b > a ? <i key={s.id} className={s.kind} style={{ left: `${((a - ws) / span) * 100}%`, width: `${((b - a) / span) * 100}%` }} /> : null; })}</div>
      <span className="t">{text}</span>
    </button>
  );
}

// ---------------- unit page ----------------
export function UnitPage({ id }: { id: string }) {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [a, setA] = useState<Avail | null>(null);
  const [edit, setEdit] = useState(false);
  const [err, setErr] = useState('');
  const load = () => api(`/api/ops/units/${id}`).then(setD).catch(e => setErr(e.message));
  useEffect(() => { load(); if (meta) api<Avail>(`/api/ops/availability?from=${meta.today}&days=14`).then(setA); }, [id]);
  if (err) return <div className="empty"><h1>{err}</h1><Link to="/fleet">Back to fleet</Link></div>;
  if (!d || !meta) return <Skeleton rows={8} />;
  const u = d.unit;
  const cal = a?.units.find(x => x.id === u.id);
  const st = UNIT_STATUS[u.status] ?? { label: u.status, tone: '' };
  const serviceDays = u.service_due_date ? daysFrom(meta.today, u.service_due_date) : null;
  const write = can(meta, 'fleet.write'), book = can(meta, 'book');
  // Jobs still booked on a truck that is down: each needs a replacement (the board flags them too).
  const stranded = ['out_of_service', 'in_shop'].includes(u.status) ? (d.upcoming ?? []).filter((x: any) => x.kind === 'job' && x.number && x.end_at > `${meta.today}T00:00` && !['complete', 'ticketed', 'invoiced', 'cancelled'].includes(x.job_status)) : [];
  async function setStatus(status: string) {
    const note = status === 'active' ? '' : prompt(status === 'in_shop' ? 'What is it in for? (shown on the board)' : 'Why is it out of service?') ?? null;
    if (note === null) return;
    try {
      const r = await api<{ needs?: string }>(`/api/ops/units/${u.id}`, { method: 'PATCH', json: { status, status_note: note } });
      toast(r.needs ? `${u.unit_no} is down. ${r.needs}: it is flagged on the board.` : 'Status updated.');
      load();
    } catch (e: any) { toast(e.message); }
  }
  async function serviced() {
    const km = prompt(`Odometer at service (km)? Leave blank to keep ${u.odometer_km ? fmtInt(u.odometer_km) : 'unknown'}.`, '');
    if (km === null) return;
    try { const r = await api(`/api/ops/units/${u.id}/serviced`, { method: 'POST', json: { km: km ? Number(km.replace(/\D/g, '')) : undefined } }); toast(`Serviced. Next due ${r.service_due_date ?? '—'}.`); load(); } catch (e: any) { toast(e.message); }
  }
  async function meter() {
    const km = prompt(`Odometer now (km)? Last: ${u.odometer_km ? fmtInt(u.odometer_km) : 'none'}. Leave blank to skip.`, ''); if (km === null) return;
    const hrs = u.engine_hours != null || u.service_interval_hours ? prompt(`Engine hours now? Last: ${u.engine_hours ?? 'none'}. Leave blank to skip.`, '') : '';
    if (hrs === null) return;
    try { const r = await api(`/api/ops/units/${u.id}/meter`, { method: 'POST', json: { odometer_km: km ? Number(km.replace(/\D/g, '')) : undefined, engine_hours: hrs ? Number(hrs.replace(/\D/g, '')) : undefined } }); toast(r.service.blocked ? `Saved. ${u.unit_no} is now ${r.service.blocked}: it drops off the board until serviced.` : r.service.warn ? `Saved. ${r.service.warn}.` : 'Reading saved.'); load(); }
    catch (e: any) { toast(e.message); }
  }
  async function shopBlock() {
    const date = prompt('Shop day (YYYY-MM-DD)?', u.service_due_date && u.service_due_date >= meta!.today ? u.service_due_date : meta!.today); if (!date) return;
    const note = prompt('What work?', 'Scheduled PM service') ?? '';
    try { await api('/api/ops/bookings', { method: 'POST', json: { unit_id: u.id, kind: 'maintenance', start_at: `${date}T07:00`, end_at: `${date}T15:00`, note } }); toast('Booked into the shop.'); load(); }
    catch (e: any) { toast(e.message === 'Conflicts' ? 'That day clashes with a booking. Move the job first.' : e.message); }
  }
  return (
    <>
      <div className="ent-head">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="crumb"><Link to="/fleet">Fleet</Link> / {u.type_label}</div>
          <div className="row wrap"><h1 className="mono" style={{ fontFamily: 'var(--serif)' }}>{u.unit_no}</h1><span className={`pill ${st.tone}`}>{st.label}</span>{serviceDays != null && serviceDays <= 0 && <span className="pill amber">Service overdue</span>}<SampleTag on={u.sample} /></div>
          <div className="mute" style={{ marginTop: 4 }}>{[u.year, u.make, u.model].filter(Boolean).join(' ')}{u.capacity ? ` · ${u.capacity}` : ''} · {u.yard ?? 'no yard'}</div>
          {u.status_note && <div className="note" style={{ marginTop: 10, maxWidth: 560 }}>{u.status_note}</div>}
          {stranded.length > 0 && <div className="cf block" style={{ marginTop: 8, maxWidth: 560 }}><i>!</i><span>Still booked on {stranded.length > 1 ? `${stranded.length} jobs` : 'a job'} that {stranded.length > 1 ? 'need' : 'needs'} a replacement truck: {stranded.slice(0, 6).map((x: any, i: number) => <span key={x.id}>{i > 0 && ' · '}<Link to={`/board?d=${x.start_at.slice(0, 10)}`}><b>{x.number}</b> {dayLabel(x.start_at.slice(0, 10), { weekday: 'short' })} {hm(x.start_at)}</Link></span>)}{stranded.length > 6 ? ` · and ${stranded.length - 6} more` : ''}</span></div>}
        </div>
        <div className="row wrap noprint">
          {write && u.status === 'active' && <button className="btn ghost sm" onClick={() => setStatus('in_shop')}>Into shop</button>}
          {write && u.status === 'active' && <button className="btn ghost sm" onClick={() => setStatus('out_of_service')}>Out of service</button>}
          {write && u.status !== 'active' && <button className="btn sm" onClick={() => setStatus('active')}>Back in service</button>}
          {book && <button className="btn ghost sm" onClick={shopBlock}>Book shop time</button>}
          {(write || meta.role === 'field') && <button className="btn ghost sm" onClick={meter}>Enter km / hours</button>}
          {write && <button className="btn ghost sm" onClick={serviced}>Mark serviced</button>}
          {write && <button className="btn ghost sm" onClick={() => setEdit(true)}>Edit</button>}
        </div>
      </div>
      <div className="ent-grid">
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Next two weeks</h2><Link to="/fleet" className="small mute">Whole fleet</Link></div>
            <div className="cal7">{cal ? cal.days.map(x => <a key={x.date} href={`/board?d=${x.date}`} onClick={e => { e.preventDefault(); go(`/board?d=${x.date}`); }} className={`c ${x.state}`} title={[STATE_TEXT[x.state], x.reason, ...x.segs.map(s => s.label)].filter(Boolean).join('\n')}>{dayLabel(x.date, { weekday: 'narrow' })}<small>{dayLabel(x.date, { day: 'numeric' })}</small></a>) : <div className="skeleton" style={{ gridColumn: '1/-1', height: 34 }} />}</div>
            {d.upcoming.length === 0 ? <div className="empty small">Nothing booked.</div> : (
              <table className="log"><tbody>{d.upcoming.map((b: any) => (
                <tr key={b.id} className={b.job_id ? 'click' : ''} onClick={() => b.job_id && go(`/jobs/${b.job_id}`)}>
                  <td style={{ width: 150 }}><b>{dayLabel(b.start_at.slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric' })}</b><div className="tiny mute">{hm(b.start_at)}–{hm(b.end_at)}</div></td>
                  <td>{b.kind === 'job' ? <>{b.number} · {b.customer}<div className="tiny mute">{b.title}{b.crew ? ` · ${b.crew}` : ' · no crew yet'}</div></> : <><span className="pill amber">{b.kind === 'maintenance' ? 'Shop' : 'Reserved'}</span> {b.note}</>}</td>
                </tr>))}</tbody></table>
            )}
          </div>
          <Inspections unitId={u.id} />
          <Comments entity="unit" id={u.id} />
          <Timeline events={d.timeline} entity="unit" id={u.id} onAdded={load} />
        </div>
        <div className="stack" style={{ gap: 14 }}>
          <div className="grid g2" style={{ gap: 10 }}>
            <div className="sheet stat"><div className="eyebrow">Utilization · 30 d</div><div className="v">{d.stats.utilization}%</div><div className="d">{Math.round(d.stats.hours)} h on {plural(d.stats.jobs, 'job')}</div></div>
            <div className="sheet stat"><div className="eyebrow">Next service</div><div className="v" style={{ fontSize: 22, color: serviceDays != null && serviceDays <= 3 ? 'var(--amber)' : undefined }}>{serviceDays == null ? '—' : serviceDays < 0 ? `${-serviceDays} d over` : serviceDays === 0 ? 'Today' : `${serviceDays} d`}</div><div className="d">{u.service_due_date ?? 'no interval set'}</div></div>
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Details</h2></div>
            <KV rows={[
              ['Type', u.type_label], ['Driver needs', u.powered ? `Class ${u.licence_class}${u.need_air ? ' + air brake' : ''}` : 'Towed / no driver'],
              ['Tickets', JSON.parse(u.need_tickets || '[]').join(', ') || null], ['Yard', u.yard], ['VIN', u.vin ? <span className="mono">{u.vin}</span> : null], ['Plate', u.plate],
              ['Registration', <Expiry date={u.reg_expiry} today={meta.today} />], ['CVIP', <Expiry date={u.cvip_expiry} today={meta.today} />],
              ['Odometer', u.odometer_km ? `${fmtInt(u.odometer_km)} km` : null], ['Engine hours', u.engine_hours ? fmtInt(u.engine_hours) : null],
              ['Service every', [u.service_interval_days && `${u.service_interval_days} days`, u.service_interval_km && `${fmtInt(u.service_interval_km)} km`, u.service_interval_hours && `${u.service_interval_hours} engine h`].filter(Boolean).join(' or ') || null],
              ['Next by km', u.service_interval_km && u.last_service_km != null && u.odometer_km != null ? <KmLeft left={u.last_service_km + u.service_interval_km - u.odometer_km} unit="km" /> : null],
              ['Next by hours', u.service_interval_hours && u.last_service_hours != null && u.engine_hours != null ? <KmLeft left={u.last_service_hours + u.service_interval_hours - u.engine_hours} unit="h" /> : null],
              ['Last service', u.last_service_date ? `${u.last_service_date}${u.last_service_km ? ` · ${fmtInt(u.last_service_km)} km` : ''}` : null],
              ['Day rate', u.day_rate ? `$${fmtInt(u.day_rate)}` : null], ['Location', <span className="mute">Last job site · telematics not connected</span>],
            ]} />
          </div>
        </div>
      </div>
      {edit && <UnitForm unit={u} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); load(); }} />}
    </>
  );
}

export function UnitForm({ unit, onClose, onSaved }: { unit?: any; onClose: () => void; onSaved: (id: string) => void }) {
  const { meta, reload } = useMeta();
  const [f, setF] = useState<any>(unit ?? { type: meta?.types[0]?.code ?? 'vac', yard_id: meta?.yards[0]?.id ?? '', service_interval_days: 90 });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  async function save() {
    setBusy(true);
    try {
      const body = Object.fromEntries(['unit_no', 'type', 'make', 'model', 'year', 'vin', 'plate', 'yard_id', 'reg_expiry', 'cvip_expiry', 'odometer_km', 'engine_hours', 'service_interval_days', 'service_interval_km', 'service_interval_hours', 'service_due_date', 'capacity', 'day_rate', 'notes'].map(k => [k, f[k] ?? '']));
      if (unit) { await api(`/api/ops/units/${unit.id}`, { method: 'PATCH', json: body }); onSaved(unit.id); }
      else { const r = await api('/api/ops/units', { method: 'POST', json: body }); reload(); onSaved(r.id); }
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  const F = (k: string, label: string, type = 'text', ph = '') => <div className="field"><label>{label}</label><input className="input" type={type} value={f[k] ?? ''} onChange={set(k)} placeholder={ph} /></div>;
  return (
    <div className="modal-back" onClick={onClose}><div className="modal" onClick={e => e.stopPropagation()}>
      <div className="panel-h"><h2>{unit ? `Edit ${unit.unit_no}` : 'Add a unit'}</h2><button className="x" onClick={onClose}>×</button></div>
      <div className="panel-b">
        <div className="two">{F('unit_no', 'Unit #', 'text', 'V-110')}
          <div className="field"><label>Type</label><select className="select" value={f.type} onChange={set('type')}>{meta?.types.map(t => <option key={t.code} value={t.code}>{t.label}</option>)}</select></div></div>
        <div className="two">{F('make', 'Make')}{F('model', 'Model')}</div>
        <div className="two">{F('year', 'Year', 'number')}
          <div className="field"><label>Yard</label><select className="select" value={f.yard_id ?? ''} onChange={set('yard_id')}><option value="">—</option>{meta?.yards.map(y => <option key={y.id} value={y.id}>{y.name}</option>)}</select></div></div>
        <div className="two">{F('vin', 'VIN')}{F('plate', 'Plate')}</div>
        <div className="two">{F('reg_expiry', 'Registration expiry', 'date')}{F('cvip_expiry', 'CVIP expiry', 'date')}</div>
        <div className="two">{F('odometer_km', 'Odometer (km)', 'number')}{F('engine_hours', 'Engine hours', 'number')}</div>
        <div className="two">{F('service_interval_days', 'Service every (days)', 'number')}{F('service_due_date', 'Next service due', 'date')}</div>
        <div className="two">{F('service_interval_km', 'or every (km)', 'number', '25000')}{F('service_interval_hours', 'or every (engine hours)', 'number', '500')}</div>
        <div className="two">{F('capacity', 'Capacity', 'text', '16 m³')}{F('day_rate', 'Day rate ($)', 'number')}</div>
      </div>
      <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" onClick={save} disabled={busy}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Saving</> : 'Save'}</button></div>
    </div></div>
  );
}

function KmLeft({ left, unit }: { left: number; unit: string }) {
  if (left <= 0) return <span className="pill red">{fmtInt(-left)} {unit} overdue</span>;
  return <span className={left < (unit === 'km' ? 1500 : 30) ? 'pill amber' : ''}>{fmtInt(left)} {unit} to go</span>;
}

function Inspections({ unitId }: { unitId: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { api(`/api/ops/units/${unitId}/inspections`).then(r => setRows(r.inspections)).catch(() => setRows([])); }, [unitId]);
  if (!rows || !rows.length) return null;
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Inspections</h2><span className="tiny mute">from the driver's phone</span></div>
      <table className="log"><tbody>{rows.map(r => (
        <tr key={r.id}>
          <td style={{ width: 140 }}><b className="small">{new Date(r.at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</b><div className="tiny mute">{r.kind === 'posttrip' ? 'Post-trip' : 'Pre-trip'} · {r.author}</div></td>
          <td>{r.passed ? <span className="pill green">Passed</span> : <span className="pill red">Defects</span>} <span className="small">{r.items.filter((i: any) => !i.ok).map((i: any) => i.item + (i.note ? `: ${i.note}` : '')).join('; ')}</span>{r.odometer_km ? <div className="tiny mute">{fmtInt(r.odometer_km)} km</div> : null}</td>
          <td className="n">{r.has_photo ? <a className="small" href={`/api/ops/inspections/${r.id}/photo`} target="_blank" rel="noreferrer">Photo</a> : null}</td>
        </tr>))}</tbody></table>
    </div>
  );
}
