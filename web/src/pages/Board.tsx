// The dispatch board: one day, rows = trucks (or crews), columns = hours. Jobs wait in the tray on the left;
// place them on a truck by dragging (desktop), tapping Place then a row (phone), or asking Suggest.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton, useSession } from '../ui';
import { MapDay } from './MapDay';
import { useMeta, can, addDays, hm, hoursOf, endOf, dayLabel, shortName, typeLabel, plural, type Board as BoardData, type BoardJob, type BoardUnit, type BoardPerson, type Booking, type Conflict, type DownUnit } from '../ops';
import { JobForm } from './Jobs';

type Draft = { booking_id?: string; job?: BoardJob | null; unit_id: string; kind: 'job' | 'maintenance' | 'reserved'; start_at: string; end_at: string; crew: { person_id: string; role: string }[]; note: string };

function nowHours(tz: string) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  return Number(p.find(x => x.type === 'hour')!.value) % 24 + Number(p.find(x => x.type === 'minute')!.value) / 60;
}
const overlaps = (a: { start_at: string; end_at: string }, s: string, e: string) => a.start_at < e && a.end_at > s;

export default function Board() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const initial = new URLSearchParams(location.search).get('d');
  const [date, setDate] = useState(initial && /^\d{4}-\d{2}-\d{2}$/.test(initial) ? initial : meta?.today ?? new Date().toISOString().slice(0, 10));
  const [b, setB] = useState<BoardData | null>(null);
  const [err, setErr] = useState('');
  const [view, setView] = useState<'units' | 'crews' | 'map'>('units');
  const [yard, setYard] = useState('');
  const [placing, setPlacing] = useState<BoardJob | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [suggestFor, setSuggestFor] = useState<BoardJob | null>(null);
  const [replaceFor, setReplaceFor] = useState<{ job: BoardJob; down: BoardJob['down'][number] } | null>(null);
  const [newJob, setNewJob] = useState(false);
  const [mtab, setMtab] = useState<'tray' | 'timeline'>('timeline');
  const canBook = can(meta, 'book');

  const load = () => api<BoardData>(`/api/ops/board?date=${date}`).then(d => { setB(d); setErr(''); }).catch(e => setErr(e.message));
  useEffect(() => { setB(null); load(); history.replaceState(null, '', `/board${date !== meta?.today ? `?d=${date}` : ''}`); }, [date]);
  // Live updates: a tiny "pulse" request every 10 s. When another dispatcher (or the customer portal, or the
  // evening job) changes anything, the board reloads, unless you're mid-edit, then it reloads when you close.
  const { user } = useSession();
  const pulse = useRef<number | null>(null);
  const [stale, setStale] = useState('');
  const busyRef = useRef(false); busyRef.current = !!(draft || suggestFor || replaceFor || newJob);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      if (document.hidden) return;
      try {
        const p = await api<{ v: number; title: string; actor: string }>('/api/ops/pulse');
        if (!alive) return;
        if (pulse.current != null && p.v !== pulse.current) {
          const mine = p.actor === (user?.name || user?.email);
          if (busyRef.current) setStale(mine ? '' : `${p.actor}: ${p.title}`);
          else { load(); if (!mine) toast(`Updated by ${p.actor}: ${p.title}`); }
        }
        pulse.current = p.v;
      } catch { /* offline: try again next tick */ }
    };
    tick(); const iv = setInterval(tick, 10_000); const vis = () => !document.hidden && tick();
    document.addEventListener('visibilitychange', vis);
    return () => { alive = false; clearInterval(iv); document.removeEventListener('visibilitychange', vis); };
  }, [date]);
  useEffect(() => { if (!draft && !suggestFor && !replaceFor && !newJob && stale) { load(); toast(`Updated by ${stale}`); setStale(''); } }, [draft, suggestFor, replaceFor, newJob]);

  useEffect(() => { if (b && placing) { const j = b.jobs.find(x => x.id === placing.id); setPlacing(j && j.open > 0 ? j : null); } }, [b]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPlacing(null); } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);

  // Jobs whose truck has gone down come first: they were covered a minute ago and someone is waiting on them.
  const stranded = (b?.jobs ?? []).filter(j => j.down?.length > 0);
  const open = [...stranded, ...(b?.jobs ?? []).filter(j => !j.down?.length && (j.open > 0 || j.missingCrew > 0))];
  const done = (b?.jobs ?? []).filter(j => !j.down?.length && j.open === 0 && j.missingCrew === 0);
  const unitsNeeded = (b?.jobs ?? []).reduce((n, j) => n + j.needs.reduce((m, x) => m + x.qty, 0), 0);
  const unitsBooked = (b?.jobs ?? []).reduce((n, j) => n + j.needs.reduce((m, x) => m + Math.min(x.qty, x.booked), 0), 0);
  const down = (b?.units ?? []).filter(u => u.blocks.length);
  const off = (b?.people ?? []).filter(p => p.off);

  function startDraft(job: BoardJob | null, unit: BoardUnit, booking?: Booking) {
    if (!canBook) { toast('Your role can view the board but not book. Ask a dispatcher.'); return; }
    if (booking) { setDraft({ booking_id: booking.id, job: b!.jobs.find(j => j.id === booking.job_id) ?? null, unit_id: booking.unit_id, kind: booking.kind, start_at: booking.start_at, end_at: booking.end_at, crew: booking.crew.map(c => ({ person_id: c.person_id, role: c.role })), note: booking.note }); return; }
    const start = job ? `${date}T${job.req_start}` : `${date}T07:00`;
    const ty = b!.types.find(t => t.code === unit.type);
    const roles = ty?.powered ? ['operator', ...Array(Math.max(0, (job?.crew_size ?? ty.crew_size ?? 1) - 1)).fill('swamper')] : [];
    setDraft({ job, unit_id: unit.id, kind: job ? 'job' : 'reserved', start_at: start, end_at: endOf(start, job?.hours ?? 8), crew: roles.map(r => ({ person_id: '', role: r })), note: '' });
  }

  async function moveBooking(bookingId: string, unitId: string) {
    try { await api(`/api/ops/bookings/${bookingId}`, { method: 'PATCH', json: { unit_id: unitId } }); toast('Moved.'); load(); }
    catch (e: any) { toast(e.message === 'Conflicts' ? 'Can’t move there: it clashes. Open the booking to see why.' : e.message); }
  }

  if (!meta) return null;
  return (
    <>
      <div className="bhead">
        <h1>Board</h1>
        <div className="datenav">
          <button onClick={() => setDate(addDays(date, -1))} aria-label="Previous day">‹</button>
          <label className="lbl" style={{ position: 'relative', cursor: 'pointer' }}>{dayLabel(date, { weekday: 'short', month: 'short', day: 'numeric' })}{date === meta.today ? ' · Today' : ''}
            <input type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)} onClick={e => (e.target as any).showPicker?.()} style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }} /></label>
          <button onClick={() => setDate(addDays(date, 1))} aria-label="Next day">›</button>
        </div>
        {date !== meta.today && <button className="btn ghost sm" onClick={() => setDate(meta.today)}>Today</button>}
        <div className="seg"><button className={view === 'units' ? 'on' : ''} onClick={() => setView('units')}>Trucks</button><button className={view === 'crews' ? 'on' : ''} onClick={() => setView('crews')}>Crews</button><button className={view === 'map' ? 'on' : ''} onClick={() => setView('map')}>Map</button></div>
        {(b?.yards.length ?? 0) > 1 && <select className="select sm" style={{ width: 'auto' }} value={yard} onChange={e => setYard(e.target.value)}><option value="">All yards</option>{b!.yards.map(y => <option key={y.id} value={y.id}>{y.name}</option>)}</select>}
        <span className="sp" />
        <Link to={`/sheets/${date}`} className="btn ghost sm noprint">Crew sheets</Link>
        {can(meta, 'jobs.write') && <button className="btn sm" onClick={() => setNewJob(true)}>+ Job</button>}
      </div>
      {err && <div className="err">{err}</div>}

      <div className="kpis">
        <div className="kpi"><b>{b ? b.jobs.length : '–'}</b><span>jobs</span></div>
        <div className="kpi"><b>{b ? `${unitsBooked}/${unitsNeeded}` : '–'}</b><span>units booked</span></div>
        <div className={`kpi ${open.length ? 'amber' : 'green'}`}><b>{b ? open.length : '–'}</b><span>{open.length ? 'jobs need units or crew' : 'all jobs covered'}</span></div>
        <div className="kpi"><b>{b ? b.units.filter(u => !u.blocks.length && b.types.find(t => t.code === u.type)?.powered && !b.bookings.some(x => x.unit_id === u.id)).length : '–'}</b><span>trucks free all day</span></div>
        <div className={`kpi ${down.length ? 'red' : ''}`} title={down.map(u => `${u.unit_no}: ${u.blocks.join(', ')}`).join('\n')}><b>{b ? down.length : '–'}</b><span>down: {down.slice(0, 3).map(u => u.unit_no).join(', ') || 'none'}{down.length > 3 ? '…' : ''}</span></div>
        <div className="kpi" title={off.map(p => `${p.name}: ${p.off!.reason}`).join('\n')}><b>{b ? off.length : '–'}</b><span>{off.length === 1 ? 'person off' : 'people off'}</span></div>
      </div>

      {stranded.flatMap(j => j.down.map(dn => (
        <div key={dn.booking_id} className="banner truckdown" role="alert">
          <span><b>{j.number} needs a truck.</b> {dn.unit_no} is {dn.status === 'in_shop' ? 'in the shop' : 'out of service'}{dn.reason ? `: ${dn.reason}` : ''}. {j.customer}, {hm(dn.start_at)}–{hm(dn.end_at)}.</span>
          <span className="sp" />
          {canBook ? <button className="btn sm" onClick={() => setReplaceFor({ job: j, down: dn })}>Find a replacement</button> : <span className="small">Dispatch has been told.</span>}
        </div>
      )))}
      {stale && <div className="banner note">Someone just changed the board ({stale}). It refreshes when you close this panel; saving is still checked against the latest bookings.</div>}
      {placing && (
        <div className="banner place">
          <span><b>{placing.number}</b> · {placing.customer}: {view === 'units' ? <>tap a green truck row to book it. {placing.needs.filter(n => n.booked < n.qty).map(n => `${typeLabel(b!.types, n.type)} ${n.booked}/${n.qty}`).join(' · ')}</> : 'switch to Trucks to place it.'}</span>
          <span className="sp" />
          <button className="btn ghost sm" onClick={() => setPlacing(null)}>Cancel</button>
        </div>
      )}

      <div className="mtabs"><div className="seg"><button className={mtab === 'tray' ? 'on' : ''} onClick={() => setMtab('tray')}>To schedule{b ? ` · ${open.length}` : ''}</button><button className={mtab === 'timeline' ? 'on' : ''} onClick={() => setMtab('timeline')}>{view === 'units' ? 'Trucks' : view === 'crews' ? 'Crews' : 'Map'}</button></div></div>

      <div className={`board m-${mtab}`}>
        <aside className="sheet tray">
          <div className="sheet-h"><h2>To schedule</h2><span className="tiny mute">{b ? plural(open.length, 'job') : ''}</span></div>
          {!b ? <Skeleton rows={6} /> : open.length === 0 ? <div className="empty small">Every job on {dayLabel(date, { weekday: 'long' })} has its units and crew.{can(meta, 'jobs.write') && <><br /><button className="btn ghost sm" style={{ marginTop: 10 }} onClick={() => setNewJob(true)}>+ Add a job</button></>}</div>
            : open.map(j => <JobCard key={j.id} j={j} types={b.types} sel={placing?.id === j.id} canBook={canBook}
              onPlace={() => { setPlacing(placing?.id === j.id ? null : j); setView('units'); setMtab('timeline'); }} onSuggest={() => setSuggestFor(j)} onReplace={dn => setReplaceFor({ job: j, down: dn })} onOpen={() => go(`/jobs/${j.id}`)} />)}
          {b && done.length > 0 && <>
            <div className="sheet-h" style={{ borderTop: '1px solid var(--rule)', position: 'static' }}><h2 className="small mute">Covered</h2><span className="tiny mute">{done.length}</span></div>
            {done.map(j => <JobCard key={j.id} j={j} types={b.types} canBook={false} onOpen={() => go(`/jobs/${j.id}`)} compact />)}
          </>}
        </aside>

        {!b ? <div className="sheet"><Skeleton rows={10} /></div> : view === 'map'
          ? <MapDay b={b} yard={yard} onJob={(id) => go(`/jobs/${id}`)} />
          : view === 'units'
          ? <UnitsTimeline b={b} yard={yard} placing={placing} tz={meta.company.timezone}
              onRow={(u) => { if (placing) startDraft(placing, u); else if (canBook) startDraft(null, u); }}
              onBlock={(bk) => { const j = bk.needs_unit && canBook ? b.jobs.find(x => x.id === bk.job_id) : null; const dn = j?.down.find(x => x.booking_id === bk.id); if (j && dn) { setReplaceFor({ job: j, down: dn }); return; } const u = b.units.find(x => x.id === bk.unit_id)!; startDraft(null, u, bk); }}
              onDropJob={(jobId, u) => { const j = b.jobs.find(x => x.id === jobId); if (j) startDraft(j, u); }}
              onDropBooking={moveBooking} canBook={canBook} />
          : <CrewsTimeline b={b} yard={yard} tz={meta.company.timezone} onBlock={(bk) => { const u = b.units.find(x => x.id === bk.unit_id)!; startDraft(null, u, bk); }} />}
      </div>

      {draft && b && <BookingPanel b={b} draft={draft} setDraft={setDraft} onClose={() => setDraft(null)} onSaved={(msg) => { setDraft(null); toast(msg); load(); }} />}
      {suggestFor && b && <SuggestPanel job={suggestFor} b={b} onClose={() => setSuggestFor(null)} onBooked={() => { load(); }} canBook={canBook} />}
      {replaceFor && b && <SuggestPanel job={replaceFor.job} replace={replaceFor.down} b={b} onClose={() => setReplaceFor(null)} onBooked={() => { setReplaceFor(null); load(); }} canBook={canBook} />}
      {newJob && <JobForm date={date} onClose={() => setNewJob(false)} onSaved={() => { setNewJob(false); load(); }} />}
    </>
  );
}

// After a booking lands, keep "placing" only if the job still has open units.
function JobCard({ j, types, sel, onPlace, onSuggest, onReplace, onOpen, canBook, compact }: { j: BoardJob; types: BoardData['types']; sel?: boolean; onPlace?: () => void; onSuggest?: () => void; onReplace?: (dn: BoardJob['down'][number]) => void; onOpen: () => void; canBook: boolean; compact?: boolean }) {
  const down = j.down ?? [];
  return (
    <div className={`jcard ${sel ? 'sel' : ''} ${j.priority === 'urgent' ? 'urgent' : ''} ${down.length ? 'truckdown' : ''}`} draggable={canBook && !compact}
      onDragStart={e => { e.dataTransfer.setData('text/job', j.id); e.dataTransfer.effectAllowed = 'copy'; }}>
      <div className="top"><span className="mono" data-peek={`job:${j.id}`} style={{ color: 'var(--ink-2)', fontWeight: 600 }}>{j.number}</span>{j.priority === 'urgent' && <span className="pill red">Urgent</span>}<span className="sp" /><span>{j.req_start} · {j.hours} h</span></div>
      <div className="cust" onClick={onOpen} style={{ cursor: 'pointer' }}>{j.customer}</div>
      <div className="what">{j.title}</div>
      {!compact && j.lsd && <div className="tiny mono faint" style={{ marginTop: 2 }}>{j.lsd}{j.site_name ? ` · ${j.site_name}` : ''}</div>}
      <div className="needs">
        {j.needs.map(n => <span key={n.type} className={`need ${n.booked >= n.qty ? 'ok' : ''}`}>{typeLabel(types, n.type)} {n.booked}/{n.qty}</span>)}
        {j.missingCrew > 0 && <span className="need">No operator on {j.missingCrew}</span>}
      </div>
      {down.map(dn => (
        <div key={dn.booking_id} className="downnote">
          <b>Needs a truck</b>
          <span>{dn.unit_no} is {dn.status === 'in_shop' ? 'in the shop' : 'out of service'}{dn.reason ? `: ${dn.reason}` : ''}</span>
          {canBook && !compact && <button className="btn sm" onClick={() => onReplace?.(dn)}>Find a replacement</button>}
        </div>
      ))}
      {canBook && !compact && (j.open > 0 || j.missingCrew > 0 || !down.length) && (
        <div className="acts">
          <button className="btn sm" onClick={onSuggest}>Suggest</button>
          <button className={`btn ghost sm`} onClick={onPlace}>{sel ? 'Cancel' : 'Place'}</button>
        </div>
      )}
    </div>
  );
}

function Hours({ ds, de }: { ds: number; de: number }) {
  const ticks = [];
  for (let h = ds; h <= de; h++) ticks.push(<span key={h} style={{ left: `${((h - ds) / (de - ds)) * 100}%`, display: h === ds || h === de ? 'none' : undefined }}>{String(h).padStart(2, '0')}</span>);
  return <div className="ticks">{ticks}</div>;
}

function Block({ bk, date, ds, de, onClick, draggable, warn, personView }: { bk: Booking; date: string; ds: number; de: number; onClick: () => void; draggable?: boolean; warn?: boolean; personView?: boolean }) {
  const s = Math.max(ds, hoursOf(bk.start_at, date)), e = Math.min(de, hoursOf(bk.end_at, date));
  if (e <= ds || s >= de) return null;
  const left = ((s - ds) / (de - ds)) * 100, width = ((e - s) / (de - ds)) * 100;
  const done = ['complete', 'ticketed', 'invoiced'].includes(bk.job_status ?? '');
  const op = bk.crew.find(c => c.role === 'operator');
  const cls = bk.kind !== 'job' ? bk.kind : `job ${bk.needs_unit ? 'needs-unit' : ''} ${done ? 'done' : ''} ${bk.priority === 'urgent' ? 'urgent' : ''} ${!personView && !op && bk.kind === 'job' && bk.crew.length === 0 ? 'nocrew' : ''}`;
  const title = bk.kind === 'job' ? `${bk.number} · ${bk.customer}\n${bk.title}\n${hm(bk.start_at)}–${hm(bk.end_at)}${bk.lsd ? `\n${bk.lsd}` : ''}\n${bk.crew.map(c => `${c.name} (${c.role})`).join(', ') || 'No crew yet'}` : `${bk.kind === 'maintenance' ? 'Shop' : 'Reserved'}: ${bk.note}\n${hm(bk.start_at)}–${hm(bk.end_at)}`;
  return (
    <div className={`blk ${cls}`} style={{ left: `${left}%`, width: `calc(${width}% - 2px)` }} data-peek={bk.job_id ? `job:${bk.job_id}` : undefined} title={bk.job_id ? undefined : title} onClick={e => { e.stopPropagation(); onClick(); }}
      draggable={draggable} onDragStart={e => { e.dataTransfer.setData('text/booking', bk.id); e.dataTransfer.effectAllowed = 'move'; e.stopPropagation(); }}>
      {bk.kind === 'job' ? <>
        <b>{bk.number} · {bk.customer}</b>
        <span>{bk.needs_unit && !personView ? 'Needs a truck · ' : ''}{hm(bk.start_at)}–{hm(bk.end_at)} · {bk.crew.length ? `${personView ? 'with ' : ''}${bk.crew.map(c => shortName(c.name)).join(', ')}` : personView ? 'solo' : 'no crew yet'}</span>
      </> : <><b>{bk.kind === 'maintenance' ? 'Shop' : 'Reserved'}</b><span>{bk.note}</span></>}
      {warn && <i className="warnmark" />}
    </div>
  );
}

function UnitsTimeline({ b, yard, placing, tz, onRow, onBlock, onDropJob, onDropBooking, canBook }: {
  b: BoardData; yard: string; placing: BoardJob | null; tz: string; canBook: boolean;
  onRow: (u: BoardUnit) => void; onBlock: (bk: Booking) => void; onDropJob: (jobId: string, u: BoardUnit) => void; onDropBooking: (bookingId: string, unitId: string) => void;
}) {
  const ds = b.settings.dayStart, de = b.settings.dayEnd;
  const [over, setOver] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  // Rows that just went out of service on a live update (say, a failed pre-trip) flash once so the change is seen.
  const prevDown = useRef<{ date: string; ids: Set<string> } | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    const now = new Set(b.units.filter(u => u.blocks.length).map(u => u.id));
    const prev = prevDown.current;
    if (prev && prev.date === b.date) { const f = [...now].filter(id => !prev.ids.has(id)); if (f.length) { setFresh(new Set(f)); setTimeout(() => setFresh(new Set()), 2600); } }
    prevDown.current = { date: b.date, ids: now };
  }, [b]);
  const units = b.units.filter(u => !yard || u.yard_id === yard);
  const groups = b.types.map(t => ({ t, units: units.filter(u => u.type === t.code) })).filter(g => g.units.length);
  const now = b.date === b.today ? nowHours(tz) : null;
  const pStart = placing ? `${b.date}T${placing.req_start}` : '', pEnd = placing ? endOf(pStart, placing.hours) : '';
  const wanted = new Set(placing?.needs.filter(n => n.booked < n.qty).map(n => n.type) ?? []);
  useEffect(() => { // on narrow screens, open at the first work of the day
    const el = ref.current; if (!el || el.scrollWidth <= el.clientWidth + 20) return;
    const starts = [...b.bookings.map(x => hoursOf(x.start_at, b.date)), ...b.jobs.map(j => Number(j.req_start.slice(0, 2)))].filter(h => h >= ds);
    const first = starts.length ? Math.min(...starts) - 0.5 : 6;
    const label = el.querySelector('.tl-label')?.clientWidth ?? 98;
    el.scrollLeft = Math.max(0, ((first - ds) / (de - ds)) * (el.scrollWidth - label));
  }, [b.date]);
  useEffect(() => { // when placing a job, bring the first matching truck into view
    if (!placing || !ref.current) return;
    const row = ref.current.querySelector('.tl-row.fit') ?? ref.current.querySelector('.tl-row.clash');
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [placing?.id]);

  const rowState = (u: BoardUnit) => {
    if (!placing) return '';
    if (!wanted.has(u.type)) return 'dim';
    if (u.blocks.length) return 'clash';
    return b.bookings.some(x => x.unit_id === u.id && overlaps(x, pStart, pEnd)) ? 'clash' : 'fit';
  };
  return (
    <div className="tl" ref={ref} style={{ ['--hours' as any]: de - ds }}>
      <div className="tl-inner">
        <div className="tl-hours"><div className="corner">Unit</div><Hours ds={ds} de={de} /></div>
        {groups.map(g => (
          <div key={g.t.code}>
            <div className="tl-group"><div>{g.t.label} · {g.units.length}</div><div /></div>
            {g.units.map(u => {
              const st = rowState(u);
              const mine = b.bookings.filter(x => x.unit_id === u.id);
              return (
                <div key={u.id} className={`tl-row ${st} ${over === u.id ? 'drop' : ''} ${fresh.has(u.id) ? 'fresh' : ''}`}
                  onDragOver={e => { if (!canBook) return; e.preventDefault(); setOver(u.id); }} onDragLeave={() => setOver(o => o === u.id ? '' : o)}
                  onDrop={e => { e.preventDefault(); setOver(''); const j = e.dataTransfer.getData('text/job'); const bk = e.dataTransfer.getData('text/booking'); if (j) onDropJob(j, u); else if (bk) onDropBooking(bk, u.id); }}>
                  <div className="tl-label">
                    <div className="u"><Link to={`/fleet/${u.id}`}>{u.unit_no}</Link>{u.warns.length > 0 && !u.blocks.length && <span className="dot" style={{ background: 'var(--amber)' }} title={u.warns.join('\n')} />}{u.hours > 0 && <span className={`hrs ${u.hours > 12 ? 'hot' : ''}`} style={{ marginLeft: 'auto' }}>{+u.hours.toFixed(1)} h</span>}</div>
                    <div className="s">{u.yard?.replace(/ yard$/, '') ?? 'No yard'} · {u.make} {u.model.split(' · ')[0]}</div>
                  </div>
                  <div className={`tl-track ${u.blocks.length ? 'down' : ''}`} onClick={() => { if (st === 'clash' && placing) { toast(`${u.unit_no}: ${u.blocks[0] ?? 'already booked in that window'}. Pick a green row.`); return; } if (!u.blocks.length || placing) onRow(u); }}>
                    {u.blocks.length > 0 && <div className="downlbl">{u.blocks.join(' · ')}{u.status_note ? <span className="mute" style={{ fontWeight: 400 }}>{u.status_note}</span> : null}</div>}
                    {mine.map(bk => <Block key={bk.id} bk={bk} date={b.date} ds={ds} de={de} onClick={() => onBlock(bk)} draggable={canBook && bk.kind === 'job'} />)}
                    {placing && wanted.has(u.type) && <div className="blk ghost" style={{ left: `${((Math.max(ds, hoursOf(pStart, b.date)) - ds) / (de - ds)) * 100}%`, width: `${((Math.min(de, hoursOf(pEnd, b.date)) - Math.max(ds, hoursOf(pStart, b.date))) / (de - ds)) * 100}%` }}><b>{placing.number}</b><span>{st === 'fit' ? 'free · tap to book' : 'clash'}</span></div>}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        {now != null && now > ds && now < de && <div className="nowline" style={{ left: `calc(var(--label) + (100% - var(--label)) * ${(now - ds) / (de - ds)})` }} />}
        {groups.length === 0 && <div className="empty">No units yet. <Link to="/import"><b>Import your fleet list</b></Link> or add a unit on the Fleet page.</div>}
      </div>
    </div>
  );
}

function CrewsTimeline({ b, yard, tz, onBlock }: { b: BoardData; yard: string; tz: string; onBlock: (bk: Booking) => void }) {
  const ds = b.settings.dayStart, de = b.settings.dayEnd;
  const people = b.people.filter(p => !yard || p.yard_id === yard).filter(p => p.status === 'active' || p.bookings.length);
  const groups = b.yards.map(y => ({ y, people: people.filter(p => p.yard_id === y.id) })).concat([{ y: { id: '', name: 'No yard' } as any, people: people.filter(p => !p.yard_id) }]).filter(g => g.people.length);
  const now = b.date === b.today ? nowHours(tz) : null;
  const unitNo = (id: string) => b.units.find(u => u.id === id)?.unit_no ?? '';
  return (
    <div className="tl" style={{ ['--hours' as any]: de - ds }}>
      <div className="tl-inner">
        <div className="tl-hours"><div className="corner">Person</div><Hours ds={ds} de={de} /></div>
        {groups.map(g => (
          <div key={g.y.id}>
            <div className="tl-group"><div>{g.y.name} · {g.people.length}</div><div /></div>
            {g.people.map(p => {
              const mine = b.bookings.filter(x => p.bookings.includes(x.id));
              const hot = p.hours > b.settings.warnHours;
              return (
                <div key={p.id} className="tl-row">
                  <div className="tl-label">
                    <div className="u" style={{ fontSize: 13 }}><Link to={`/people/${p.id}`}>{shortName(p.name)}</Link>{p.hours > 0 && <span className={`hrs ${hot ? 'hot' : ''}`} style={{ marginLeft: 'auto' }}>{+p.hours.toFixed(1)} h</span>}</div>
                    <div className="s">{p.position}{p.licence_class ? ` · Cl ${p.licence_class}${p.air_brake ? 'Q' : ''}` : ''}</div>
                  </div>
                  <div className={`tl-track ${p.off ? 'down' : ''}`}>
                    {p.off && <div className="downlbl">Off · {p.off.reason || 'time off'}</div>}
                    {mine.map(bk => <Block key={bk.id} bk={{ ...bk, number: `${unitNo(bk.unit_id)} · ${bk.number}`, crew: bk.crew.filter(c => c.person_id !== p.id) }} date={b.date} ds={ds} de={de} onClick={() => onBlock(bk)} personView />)}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        {now != null && now > ds && now < de && <div className="nowline" style={{ left: `calc(var(--label) + (100% - var(--label)) * ${(now - ds) / (de - ds)})` }} />}
      </div>
    </div>
  );
}

// ---------------- booking panel ----------------
function ConflictList({ list, checking, empty }: { list: Conflict[] | null; checking?: boolean; empty?: ReactNode }) {
  if (!list) return <div className="cf ok" style={{ opacity: .6 }}><i>…</i>Checking…</div>;
  if (!list.length) return <div className="cf ok"><i>✓</i>{empty ?? 'No conflicts. Unit, crew, tickets and hours all check out.'}</div>;
  const sorted = [...list].sort((a, b) => (a.level === 'block' ? 0 : 1) - (b.level === 'block' ? 0 : 1));
  return <div className="conflicts" style={{ opacity: checking ? .6 : 1 }}>{sorted.map((c, i) => <div key={i} className={`cf ${c.level}`}><i>{c.level === 'block' ? '✕' : '!'}</i><span>{c.msg}</span></div>)}</div>;
}

function personOption(p: BoardPerson, typeCode: string, role: string, busy: boolean) {
  const q = p.quals[typeCode];
  const blocks = role === 'operator' ? q?.blocks ?? [] : (q?.blocks ?? []).filter(m => !/licence|Class|air brake/i.test(m));
  const why = p.off ? `off (${p.off.reason || 'time off'})` : busy ? 'already booked then' : blocks[0];
  return { ok: !why, label: `${p.name}${p.yard ? ` · ${p.yard.replace(/ yard$/, '')}` : ''}${p.licence_class ? ` · Cl ${p.licence_class}${p.air_brake ? 'Q' : ''}` : ''}${p.hours ? ` · ${+p.hours.toFixed(1)} h today` : ''}${why ? ` — ${why}` : ''}` };
}

function BookingPanel({ b, draft, setDraft, onClose, onSaved }: { b: BoardData; draft: Draft; setDraft: (d: Draft) => void; onClose: () => void; onSaved: (msg: string) => void }) {
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const unit = b.units.find(u => u.id === draft.unit_id)!;
  const type = b.types.find(t => t.code === unit?.type);
  const job = draft.job;
  const payload = { booking_id: draft.booking_id, unit_id: draft.unit_id, job_id: job?.id ?? null, kind: draft.kind, start_at: draft.start_at, end_at: draft.end_at, crew: draft.crew.filter(c => c.person_id), note: draft.note };
  const key = JSON.stringify(payload);
  useEffect(() => {
    setChecking(true);
    const t = setTimeout(() => api<{ conflicts: Conflict[] }>('/api/ops/check', { method: 'POST', json: payload }).then(r => setConflicts(r.conflicts)).catch(() => {}).finally(() => setChecking(false)), 180);
    return () => clearTimeout(t);
  }, [key]);
  const blocked = !!conflicts?.some(c => c.level === 'block');
  const sameType = b.units.filter(u => u.type === unit?.type || (job && job.needs.some(n => n.type === u.type)));
  const others = b.units.filter(u => !sameType.includes(u));
  const isBusy = (pid: string) => b.bookings.some(x => x.id !== draft.booking_id && x.crew.some(c => c.person_id === pid) && overlaps(x, draft.start_at, draft.end_at));
  const setTime = (which: 'start_at' | 'end_at', v: string) => { if (!/^\d{2}:\d{2}$/.test(v)) return; const base = which === 'start_at' ? draft.start_at : draft.end_at; const next = { ...draft, [which]: base.slice(0, 11) + v }; if (which === 'start_at') { const dur = (Date.parse(draft.end_at + ':00Z') - Date.parse(draft.start_at + ':00Z')) / 3600_000; next.end_at = endOf(next.start_at, dur); } setDraft(next); };
  const ranked = (role: string) => b.people.filter(p => p.status === 'active').map(p => ({ p, o: personOption(p, unit.type, role, isBusy(p.id)) }))
    .sort((a, c) => Number(c.o.ok) - Number(a.o.ok) || (a.p.yard_id === unit.yard_id ? 0 : 1) - (c.p.yard_id === unit.yard_id ? 0 : 1) || a.p.hours - c.p.hours || a.p.name.localeCompare(c.p.name));

  async function save() {
    setBusy(true);
    try {
      if (draft.booking_id) await api(`/api/ops/bookings/${draft.booking_id}`, { method: 'PATCH', json: payload });
      else await api('/api/ops/bookings', { method: 'POST', json: payload });
      onSaved(draft.booking_id ? 'Booking updated.' : `${unit.unit_no} booked${job ? ` on ${job.number}` : ''}.`);
    } catch (e: any) { if (e.message === 'Conflicts') toast('Blocked by a conflict: see the list.'); else toast(e.message); api<{ conflicts: Conflict[] }>('/api/ops/check', { method: 'POST', json: payload }).then(r => setConflicts(r.conflicts)); } finally { setBusy(false); }
  }
  async function remove() {
    if (!draft.booking_id || !confirm('Take this unit and crew off the job?')) return;
    setBusy(true);
    try { await api(`/api/ops/bookings/${draft.booking_id}`, { method: 'DELETE' }); onSaved('Booking removed.'); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel" role="dialog" aria-label="Booking">
        <div className="panel-h">
          <div>
            <div className="eyebrow">{draft.booking_id ? 'Edit booking' : draft.kind === 'job' ? 'Book a unit' : 'Block time'}</div>
            <h2>{job ? `${job.number} · ${job.customer}` : draft.kind === 'maintenance' ? `Shop time · ${unit.unit_no}` : `${unit.unit_no}`}</h2>
            {job && <div className="small mute">{job.title}{job.lsd ? ` · ${job.lsd}` : ''}</div>}
          </div>
          <button className="x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="panel-b">
          {!job && !draft.booking_id && (
            <div className="field"><label>What is this block?</label>
              <div className="seg" style={{ alignSelf: 'flex-start' }}>
                <button className={draft.kind === 'reserved' ? 'on' : ''} onClick={() => setDraft({ ...draft, kind: 'reserved', crew: [] })}>Reserve</button>
                <button className={draft.kind === 'maintenance' ? 'on' : ''} onClick={() => setDraft({ ...draft, kind: 'maintenance', crew: [] })}>Shop / maintenance</button>
              </div>
              <div className="tiny mute">To book a job, use Place or Suggest on a job in the tray.</div>
            </div>
          )}
          <div className="field"><label>Unit</label>
            <select className="select" value={draft.unit_id} onChange={e => setDraft({ ...draft, unit_id: e.target.value })}>
              <optgroup label={job ? 'Types this job needs' : typeLabel(b.types, unit.type)}>{sameType.map(u => <option key={u.id} value={u.id}>{u.unit_no} · {typeLabel(b.types, u.type)} · {u.yard?.replace(/ yard$/, '')}{u.blocks.length ? ` — ${u.blocks[0]}` : b.bookings.some(x => x.unit_id === u.id && x.id !== draft.booking_id && overlaps(x, draft.start_at, draft.end_at)) ? ' — booked then' : ''}</option>)}</optgroup>
              <optgroup label="Other units">{others.map(u => <option key={u.id} value={u.id}>{u.unit_no} · {typeLabel(b.types, u.type)}</option>)}</optgroup>
            </select>
          </div>
          <div className="two">
            <div className="field"><label>Start {draft.start_at.slice(0, 10) !== b.date ? draft.start_at.slice(0, 10) : ''}</label><input className="input" type="time" step={900} value={hm(draft.start_at)} onChange={e => setTime('start_at', e.target.value)} /></div>
            <div className="field"><label>End {draft.end_at.slice(0, 10) !== draft.start_at.slice(0, 10) ? `(${draft.end_at.slice(0, 10)})` : ''}</label><input className="input" type="time" step={900} value={hm(draft.end_at)} onChange={e => { const v = e.target.value; if (!/^\d{2}:\d{2}$/.test(v)) return; let end = draft.start_at.slice(0, 11) + v; if (end <= draft.start_at) end = addDays(draft.start_at.slice(0, 10), 1) + 'T' + v; setDraft({ ...draft, end_at: end }); }} /></div>
          </div>
          {draft.kind === 'job' && type?.powered ? (
            <div className="field"><label>Crew · {type.label} needs Class {type.licence_class}{type.air_brake ? ' + air brake' : ''}{JSON.parse(type.tickets).length ? `, ${JSON.parse(type.tickets).join(', ')}` : ''}</label>
              <div className="stack" style={{ gap: 8 }}>
                {draft.crew.map((c, i) => (
                  <div key={i} className="crewrow">
                    <select className="select"  value={c.role} onChange={e => { const crew = [...draft.crew]; crew[i] = { ...c, role: e.target.value }; setDraft({ ...draft, crew }); }}>
                      <option value="operator">Operator</option><option value="swamper">Swamper</option><option value="supervisor">Supervisor</option>
                    </select>
                    <select className="select" value={c.person_id} onChange={e => { const crew = [...draft.crew]; crew[i] = { ...c, person_id: e.target.value }; setDraft({ ...draft, crew }); }}>
                      <option value="">Choose…</option>
                      <optgroup label="Qualified and free">{ranked(c.role).filter(x => x.o.ok && !draft.crew.some((y, k) => k !== i && y.person_id === x.p.id)).map(x => <option key={x.p.id} value={x.p.id}>{x.o.label}</option>)}</optgroup>
                      <optgroup label="Not available">{ranked(c.role).filter(x => !x.o.ok).map(x => <option key={x.p.id} value={x.p.id} disabled={x.p.id !== c.person_id}>{x.o.label}</option>)}</optgroup>
                    </select>
                    <button className="x" style={{ fontSize: 18, margin: 0 }} onClick={() => setDraft({ ...draft, crew: draft.crew.filter((_, k) => k !== i) })} aria-label="Remove">×</button>
                  </div>
                ))}
                <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setDraft({ ...draft, crew: [...draft.crew, { person_id: '', role: draft.crew.some(c => c.role === 'operator') ? 'swamper' : 'operator' }] })}>+ Add crew</button>
              </div>
            </div>
          ) : (
            <div className="field"><label>Note</label><input className="input" value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} placeholder={draft.kind === 'maintenance' ? 'e.g. 90-day PM service, brakes' : 'e.g. Held for Cenovus turnaround'} /></div>
          )}
          <div className="field"><label>Checks</label><ConflictList list={conflicts} checking={checking} /></div>
          {job && (
            <dl className="facts">
              <dt>Requested</dt><dd>{job.req_date} {job.req_start}, {job.hours} h</dd>
              <dt>Needs</dt><dd>{job.needs.map(n => `${typeLabel(b.types, n.type)} ×${n.qty}`).join(', ')} · {job.crew_size} per unit</dd>
              {job.scope && <><dt>Scope</dt><dd className="small">{job.scope}</dd></>}
            </dl>
          )}
        </div>
        <div className="panel-f">
          {draft.booking_id && <button className="btn ghost sm" onClick={remove} disabled={busy} style={{ color: 'var(--red)' }}>Remove</button>}
          <span className="sp" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save} disabled={busy || blocked || !conflicts}>{blocked ? 'Fix conflicts to save' : busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Saving</> : draft.booking_id ? 'Save changes' : 'Book it'}</button>
        </div>
      </div>
    </>
  );
}

// ---------------- suggest ----------------
interface SuggestOption { unit: { id: string; unit_no: string; type: string; yard: string }; crew: { person_id: string; name: string; role: string }[]; start_at: string; end_at: string; drive: { km: number; minutes: number; source: string; from: string }; reasons: string[]; conflicts: Conflict[]; score: number }
function SuggestPanel({ job, b, replace, onClose, onBooked, canBook }: { job: BoardJob; b: BoardData; replace?: DownUnit & { booking_id: string; start_at: string; end_at: string }; onClose: () => void; onBooked: () => void; canBook: boolean }) {
  const [data, setData] = useState<{ slots: { type: string; label: string; options: SuggestOption[]; none?: string }[]; filled: boolean } | null>(null);
  const [err, setErr] = useState('');
  const [booking, setBooking] = useState('');
  const run = () => { setData(null); api('/api/ops/suggest', { method: 'POST', json: { job_id: job.id, replace_booking: replace?.booking_id } }).then(setData).catch(e => setErr(e.message)); };
  useEffect(run, [job.id, replace?.booking_id]);
  async function book(o: SuggestOption, refresh = true) {
    setBooking(o.unit.id);
    try {
      if (replace) {
        // Moving the booking off the down truck: one save, checked against the latest bookings like any other.
        await api(`/api/ops/bookings/${replace.booking_id}`, { method: 'PATCH', json: { unit_id: o.unit.id, start_at: o.start_at, end_at: o.end_at, crew: o.crew.map(c => ({ person_id: c.person_id, role: c.role })) } });
        toast(`${job.number} moved from ${replace.unit_no} to ${o.unit.unit_no}${o.crew.length ? ` with ${o.crew.map(c => shortName(c.name)).join(', ')}` : ''}. ${replace.unit_no} stays ${replace.status === 'in_shop' ? 'in the shop' : 'out of service'}.`);
        onBooked(); return;
      }
      await api('/api/ops/bookings', { method: 'POST', json: { unit_id: o.unit.id, job_id: job.id, kind: 'job', start_at: o.start_at, end_at: o.end_at, crew: o.crew.map(c => ({ person_id: c.person_id, role: c.role })) } });
      toast(`${o.unit.unit_no} booked on ${job.number}${o.crew.length ? ` with ${o.crew.map(c => shortName(c.name)).join(', ')}` : ''}.`);
      onBooked(); if (refresh) run();
    } catch (e: any) { toast(e.message === 'Conflicts' ? 'Something changed: that option now clashes. Refreshing.' : e.message); run(); } finally { setBooking(''); }
  }
  async function bookAll() {
    for (const s of data!.slots) { const o = s.options[0]; if (o && !o.conflicts.some(c => c.level === 'block')) await book(o, false); }
    run();
  }
  const bestAll = data?.slots.every(s => s.options[0] && !s.options[0].conflicts.some(c => c.level === 'block'));
  return (
    <>
      <div className="panel-back" onClick={onClose} />
      <div className="panel" role="dialog" aria-label="Suggestions">
        <div className="panel-h">
          <div><div className="eyebrow">{replace ? `Replacement for ${replace.unit_no}` : 'Suggest'}</div><h2>{job.number} · {job.customer}</h2><div className="small mute">{job.title} · {replace ? `${hm(replace.start_at)}–${hm(replace.end_at)}` : `${job.req_start}, ${job.hours} h`}{job.lsd ? ` · ${job.lsd}` : ''}</div></div>
          <button className="x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="panel-b">
          {err && <div className="err">{err}</div>}
          {replace && <div className="cf block"><i>!</i><span>{replace.unit_no} is {replace.status === 'in_shop' ? 'in the shop' : 'out of service'}{replace.reason ? `: ${replace.reason}` : ''}. Pick a truck to take this job over. The crew stays with the job where they are qualified on the new truck.</span></div>}
          {!data && !err && <><div className="small mute">Checking every free, qualified unit and crew, and real drive times from each yard or previous job…</div><Skeleton rows={6} /></>}
          {data?.filled && <div className="cf ok"><i>✓</i>This job has all its units. Open a booking on the board to change crew.</div>}
          {data?.slots.map((s, si) => (
            <div key={si} className="stack" style={{ gap: 8 }}>
              <div className="slot-h">{s.label}{data.slots.filter(x => x.type === s.type).length > 1 ? ` #${data.slots.slice(0, si + 1).filter(x => x.type === s.type).length}` : ''}</div>
              {s.none && <div className="cf warn"><i>!</i>{s.none}</div>}
              {s.options.map((o, oi) => {
                const blocked = o.conflicts.some(c => c.level === 'block');
                return (
                  <div key={o.unit.id} className={`opt ${oi === 0 ? 'best' : ''}`}>
                    <div className="row"><b style={{ fontSize: 15, whiteSpace: 'nowrap' }}>{o.unit.unit_no}</b><span className="small mute">{o.unit.yard}</span>{oi === 0 && <span className="pill green">Best</span>}<span className="sp" />
                      {o.drive.minutes > 0 && <span className="small"><b>{o.drive.minutes} min</b> <span className="mute">· {o.drive.km} km</span></span>}</div>
                    <div className="small">{o.crew.length ? o.crew.map(c => `${c.name} (${c.role})`).join(' · ') : <span className="mute">No crew needed</span>}</div>
                    <ul>{o.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                    {o.conflicts.length > 0 && <ConflictList list={o.conflicts} />}
                    {canBook && <button className={`btn sm ${oi === 0 ? '' : 'ghost'}`} style={{ justifySelf: 'start' }} disabled={blocked || !!booking} onClick={() => book(o)}>{booking === o.unit.id ? (replace ? 'Moving…' : 'Booking…') : `Book ${o.unit.unit_no}${o.crew.length ? ' + crew' : ''}`}</button>}
                  </div>
                );
              })}
            </div>
          ))}
          {data && !data.filled && <div className="tiny mute">Ranked by drive time from each unit's yard or the site of its previous job that day (Azure Maps truck routing), then crew fit: licence class, air brake, required tickets valid on the day, hours already booked and home yard. Nothing is booked until you confirm.</div>}
        </div>
        {canBook && data && data.slots.length > 1 && !replace && <div className="panel-f"><span className="sp" /><button className="btn" disabled={!bestAll || !!booking} onClick={bookAll}>Book all best picks</button></div>}
      </div>
    </>
  );
}
