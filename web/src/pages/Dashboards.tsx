// Dashboards a person builds (docs/TIERS-PLAN.md). In market mode: market widgets (activity, operators, headlines,
// write-ups, share prices). In Team mode: the company's own trucks and people. Each widget reads an API that already
// checks plan, mode and role on the server; the builder only offers widgets the server says you can add.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, fmtInt, when } from '../api';
import { toast } from '../ui';
import { makeMap, maplibregl } from '../map';

interface Widget { id: string; type: string; title: string; size: 's' | 'm' | 'l'; settings: Record<string, string> }
interface Dash { id: string; name: string; mode: string; widgets: Widget[]; shared_role?: string | null; readOnly?: boolean }
interface CatalogItem { type: string; label: string; settings: string[] }
interface DashData { mode: 'market' | 'team'; plan: string; max: number; canBuild: boolean; canShare: boolean; catalog: CatalogItem[]; dashboards: Dash[]; shared: Dash[]; suggested: Widget[] }

/** Close a panel with the Escape key. */
export function useEscape(onClose: () => void) {
  useEffect(() => { const f = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, [onClose]);
}

const SETTING_LABEL: Record<string, string> = { days: 'Days back', area: 'Area (town, field or LSD)', q: 'Only headlines with', symbols: 'Symbols (comma separated)', yard: 'Yard', status: 'Only this state' };
const STATE_PILL: Record<string, string> = { 'on a job': 'blue', 'booked later': '', free: 'green', 'in the shop': 'amber', 'on shift': 'blue', 'booked today': '', 'check-in overdue': 'red', 'done for the day': '', 'not booked': '', off: '' };

export default function Dashboards({ inExplore = false }: { inExplore?: boolean }) {
  const [d, setD] = useState<DashData | null>(null);
  const [err, setErr] = useState('');
  const [cur, setCur] = useState<string>('');
  const [edit, setEdit] = useState<Dash | null>(null);
  const load = () => api<DashData>('/api/dash').then(x => { setD(x); setErr(''); setCur(c => c && [...x.dashboards, ...x.shared].some(y => y.id === c) ? c : (x.dashboards[0] ?? x.shared[0])?.id ?? ''); }).catch(e => setErr(e.message));
  useEffect(() => { load(); }, []);
  if (err) return <div className="sheet"><div className="empty"><h2 style={{ marginBottom: 6 }}>Dashboards</h2>{err}</div></div>;
  if (!d) return <div className="sheet"><div className="empty">Loading</div></div>;
  const all = [...d.dashboards, ...d.shared];
  const shown = all.find(x => x.id === cur) ?? null;
  const preview: Dash | null = shown ?? (d.suggested.length ? { id: '', name: 'Suggested', mode: d.mode, widgets: d.suggested } : null);

  async function save(x: Dash) {
    try {
      if (x.id) await api(`/api/dash/${x.id}`, { method: 'PUT', json: { name: x.name, widgets: x.widgets } });
      else { const r = await api('/api/dash', { method: 'POST', json: { mode: d!.mode, name: x.name, widgets: x.widgets } }); setCur(r.id); }
      setEdit(null); toast('Dashboard saved.'); load();
    } catch (e: any) { toast(e.message); }
  }
  async function remove(x: Dash) { if (!confirm(`Remove the dashboard "${x.name}"?`)) return; try { await api(`/api/dash/${x.id}`, { method: 'DELETE' }); setCur(''); load(); } catch (e: any) { toast(e.message); } }
  async function share(x: Dash, role: string | null) { try { await api(`/api/dash/${x.id}/share`, { method: 'POST', json: { role } }); toast(role ? `Everyone with the ${role} role now sees "${x.name}".` : 'No longer published.'); load(); } catch (e: any) { toast(e.message); } }

  return (
    <div className="dash">
      <div className="head">
        <div><h1>{d.mode === 'team' ? 'Team dashboard' : 'Market dashboard'}</h1><p>{d.mode === 'team' ? 'Your own trucks and people. Pick what you see; everyone still sees only what their role allows.' : 'Facilities, activity, headlines and write-ups in one place.'}</p></div>
        <div className="row wrap">
          {all.length > 1 && <select className="input" aria-label="Pick a dashboard" value={cur} onChange={e => setCur(e.target.value)}>{all.map(x => <option key={x.id} value={x.id}>{x.name}{x.readOnly ? ' (published to you)' : ''}</option>)}</select>}
          {d.canBuild && shown && !shown.readOnly && <button className="btn ghost" onClick={() => setEdit(JSON.parse(JSON.stringify(shown)))}>Edit</button>}
          {d.canBuild && d.dashboards.length < (d.max ?? 20) && <button className="btn" onClick={() => setEdit({ id: '', name: d.dashboards.length ? 'New dashboard' : 'My dashboard', mode: d.mode, widgets: shown ? [] : d.suggested })}>{d.dashboards.length ? 'New dashboard' : 'Save this layout'}</button>}
        </div>
      </div>
      {shown && d.canShare && !shown.readOnly && (
        <div className="row small mute dash-share">Published to: <select className="input sm" aria-label="Publish to a role" value={shown.shared_role ?? ''} onChange={e => share(shown, e.target.value || null)}><option value="">Only me</option><option value="dispatcher">Dispatchers</option><option value="office">Office</option><option value="sales">Sales</option><option value="field">Field crews</option></select></div>
      )}
      {!shown && d.suggested.length > 0 && <p className="small mute">{d.canBuild ? 'A suggested layout. Save it to keep it, or change the widgets first.' : 'A suggested layout. In the demo nothing is saved.'}</p>}
      {!preview ? <div className="sheet"><div className="empty">No dashboard has been published to your role yet. An owner can publish one.</div></div> : (
        <div className="dash-grid">
          {preview.widgets.length ? preview.widgets.map(w => <WidgetCard key={w.id + w.type} w={w} />) : <div className="sheet"><div className="empty">No widgets yet. Edit to add some.</div></div>}
        </div>
      )}
      {edit && <Builder dash={edit} catalog={d.catalog} onCancel={() => setEdit(null)} onSave={save} onRemove={edit.id ? () => { remove(edit); setEdit(null); } : undefined} inExplore={inExplore} />}
    </div>
  );
}

function Builder({ dash, catalog, onCancel, onSave, onRemove }: { dash: Dash; catalog: CatalogItem[]; onCancel: () => void; onSave: (d: Dash) => void; onRemove?: () => void; inExplore?: boolean }) {
  const [x, setX] = useState<Dash>(dash);
  useEscape(onCancel);
  const set = (i: number, patch: Partial<Widget>) => setX({ ...x, widgets: x.widgets.map((w, j) => j === i ? { ...w, ...patch } : w) });
  const move = (i: number, by: number) => { const ws = [...x.widgets]; const [w] = ws.splice(i, 1); ws.splice(Math.max(0, Math.min(ws.length, i + by)), 0, w); setX({ ...x, widgets: ws }); };
  const add = (c: CatalogItem) => setX({ ...x, widgets: [...x.widgets, { id: `w${Date.now().toString(36)}`, type: c.type, title: c.label, size: c.type === 'fleet_map' ? 'l' : 'm', settings: {} }] });
  return (
    <>
      <div className="panel-back" onClick={onCancel} />
      <div className="panel" role="dialog" aria-modal="true" aria-label="Edit dashboard">
        <div className="panel-h"><h2>Edit dashboard</h2><span className="sp" /><button className="x" aria-label="Close" onClick={onCancel}>×</button></div>
        <div className="panel-b stack">
          <div className="field"><label htmlFor="dname">Name</label><input id="dname" className="input" value={x.name} maxLength={60} onChange={e => setX({ ...x, name: e.target.value })} /></div>
          <div className="stack" style={{ gap: 8 }}>
            {x.widgets.map((w, i) => {
              const c = catalog.find(cc => cc.type === w.type);
              return (
                <div key={w.id} className="sheet dash-ed">
                  <div className="row"><b className="small">{c?.label ?? w.type}</b><span className="sp" />
                    <button className="btn ghost sm" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>Up</button>
                    <button className="btn ghost sm" aria-label="Move down" disabled={i === x.widgets.length - 1} onClick={() => move(i, 1)}>Down</button>
                    <button className="btn ghost sm" onClick={() => setX({ ...x, widgets: x.widgets.filter((_, j) => j !== i) })}>Remove</button></div>
                  <div className="grid g2" style={{ gap: 8, marginTop: 8 }}>
                    <div className="field"><label>Title</label><input className="input" value={w.title} maxLength={60} onChange={e => set(i, { title: e.target.value })} /></div>
                    <div className="field"><label>Size</label><select className="input" value={w.size} onChange={e => set(i, { size: e.target.value as Widget['size'] })}><option value="s">Small</option><option value="m">Medium</option><option value="l">Full width</option></select></div>
                    {(c?.settings ?? []).map(k => <div key={k} className="field"><label>{SETTING_LABEL[k] ?? k}</label><input className="input" value={w.settings[k] ?? ''} maxLength={80} onChange={e => set(i, { settings: { ...w.settings, [k]: e.target.value } })} /></div>)}
                  </div>
                </div>
              );
            })}
          </div>
          <div><div className="eyebrow" style={{ marginBottom: 6 }}>Add a widget</div><div className="row wrap">{catalog.map(c => <button key={c.type} className="btn ghost sm" onClick={() => add(c)}>+ {c.label}</button>)}</div></div>
        </div>
        <div className="panel-f">{onRemove && <button className="btn ghost" onClick={onRemove}>Remove dashboard</button>}<span className="sp" /><button className="btn ghost" onClick={onCancel}>Cancel</button><button className="btn" onClick={() => onSave(x)}>Save</button></div>
      </div>
    </>
  );
}

// ---------- widgets ----------
function WidgetCard({ w }: { w: Widget }) {
  return (
    <section className={`sheet dash-w ${w.size}`} aria-label={w.title}>
      <div className="sheet-h"><h2>{w.title}</h2>{Object.values(w.settings).some(Boolean) && <span className="tiny mute">{Object.entries(w.settings).filter(([, v]) => v).map(([k, v]) => k === 'days' ? `${v} days` : v).join(' · ')}</span>}</div>
      <div className="dash-wb"><WidgetBody w={w} /></div>
    </section>
  );
}
function useData<T = any>(url: string | null) {
  const [s, setS] = useState<{ data?: T; err?: string }>({});
  useEffect(() => { if (!url) return; let live = true; api<T>(url).then(data => live && setS({ data })).catch(e => live && setS({ err: e.message })); return () => { live = false; }; }, [url]);
  return s;
}
// Team widgets all read one endpoint; share the request between them.
let teamCache: { at: number; p: Promise<any> } | null = null;
function useTeam() {
  const [s, setS] = useState<{ data?: any; err?: string }>({});
  useEffect(() => {
    if (!teamCache || Date.now() - teamCache.at > 20000) teamCache = { at: Date.now(), p: api('/api/ops/team-view') };
    let live = true; teamCache.p.then(data => live && setS({ data })).catch(e => { teamCache = null; live && setS({ err: e.message }); });
    return () => { live = false; };
  }, []);
  return s;
}
const Msg = ({ children }: { children: React.ReactNode }) => <div className="empty" style={{ padding: '20px 12px' }}>{children}</div>;
const match = (v: string | undefined, want?: string) => !want || String(v ?? '').toLowerCase().includes(want.toLowerCase());

function WidgetBody({ w }: { w: Widget }) {
  switch (w.type) {
    case 'market_totals': return <Totals />;
    case 'operators': return <OperatorsW days={w.settings.days} area={w.settings.area} />;
    case 'activity': return <ActivityW />;
    case 'news': return <NewsW q={w.settings.q} />;
    case 'writeups': return <WriteupsW />;
    case 'stocks': return <StocksW symbols={w.settings.symbols} />;
    case 'fleet_map': return <FleetMap yard={w.settings.yard} />;
    case 'fleet': return <FleetW yard={w.settings.yard} status={w.settings.status} />;
    case 'people': return <PeopleW yard={w.settings.yard} status={w.settings.status} />;
    case 'journeys': return <JourneysW />;
    case 'board': return <BoardW />;
    case 'approvals': return <ApprovalsW />;
    case 'safety': return <SafetyW />;
    case 'revenue': return <RevenueW />;
    default: return <Msg>This widget isn't available.</Msg>;
  }
}

function Totals() {
  const { data, err } = useData<any>('/api/explore/market'); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  const t = data.totals;
  return <div className="dash-kpis">{[['Facilities', t.facilities], ['Licences, 7 days', t.licences7], ['Wells spudded, 7 days', t.spuds7], ['Rigs working', t.rigs7]].map(([k, v]) => <div key={k as string}><div className="eyebrow">{k}</div><b>{fmtInt(v as number)}</b></div>)}<div className="tiny faint" style={{ gridColumn: '1/-1' }}>{data.source}{t.updated ? ` · updated ${when(t.updated)}` : ''}</div></div>;
}
function OperatorsW({ days, area }: { days?: string; area?: string }) {
  const { data, err } = useData<any>(`/api/explore/market?days=${encodeURIComponent(days || '30')}${area ? `&area=${encodeURIComponent(area)}` : ''}`); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  if (!data.operators?.length) return <Msg>No activity{area ? ` in ${area}` : ''} in the last {data.days} days.</Msg>;
  return <table className="log"><thead><tr><th>Operator</th><th className="n">Licences</th><th className="n">Spuds</th><th className="n">Rigs</th></tr></thead><tbody>{data.operators.slice(0, 10).map((o: any) => <tr key={o.operator}><td>{o.operator}</td><td className="n">{o.licences}</td><td className="n">{o.spuds}</td><td className="n">{o.rigs}</td></tr>)}</tbody></table>;
}
function ActivityW() {
  const { data, err } = useData<any>('/api/explore/market'); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  if (!data.recent?.length) return <Msg>No new wells in the last 7 days.</Msg>;
  return <ul className="dash-list">{data.recent.slice(0, 10).map((r: any) => <li key={r.id + r.day}><b>{r.name}</b><span className="small mute">{r.operator} · {r.contractor} rig {r.rig} · {String(r.day).slice(0, 10)}</span></li>)}</ul>;
}
function NewsW({ q }: { q?: string }) {
  const { data, err } = useData<any>(`/api/explore/news${q ? `?q=${encodeURIComponent(q)}` : ''}`); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  if (!data.news.length) return <Msg>No headlines{q ? ` with "${q}"` : ''} yet.</Msg>;
  return <ul className="dash-list">{data.news.slice(0, 8).map((n: any) => <li key={n.id}><a href={n.link} target="_blank" rel="noopener noreferrer">{n.title}</a><span className="tiny mute">{n.source} · {String(n.published_at).slice(0, 10)}</span></li>)}</ul>;
}
function WriteupsW() {
  const [n, setN] = useState(0);
  const { data, err } = useData<any>(`/api/explore/writeups?n=${n}`);
  const [f, setF] = useState({ kind: 'area', value: '' }); const [busy, setBusy] = useState(false);
  async function write(e: React.FormEvent) { e.preventDefault(); if (!f.value.trim()) return; setBusy(true); try { await api('/api/explore/writeup', { method: 'POST', json: f }); setN(n + 1); setF({ ...f, value: '' }); } catch (x: any) { toast(x.message); } finally { setBusy(false); } }
  if (err) return <Msg>{err}</Msg>;
  return <div className="stack" style={{ gap: 10 }}>
    <form className="row wrap" onSubmit={write}><select className="input sm" aria-label="Write about" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}><option value="area">Area</option><option value="operator">Operator</option></select><input className="input sm" style={{ flex: 1, minWidth: 140 }} aria-label="Area or operator name" placeholder={f.kind === 'area' ? 'Drayton Valley, Pembina, 10-09-053-13W5' : 'Operator name'} value={f.value} onChange={e => setF({ ...f, value: e.target.value })} /><button className="btn sm" disabled={busy}>{busy ? 'Writing' : 'Write'}</button></form>
    {!data ? <Msg>Loading</Msg> : !data.writeups.length ? <p className="small mute" style={{ margin: 0 }}>No write-ups yet. Each one cites its public sources.</p> : data.writeups.slice(0, 3).map((x: any) => <Writeup key={x.id} x={x} />)}
  </div>;
}
export function Writeup({ x }: { x: any }) {
  return <article className="writeup"><b>{x.title}</b>{x.paragraphs.map((p: any, i: number) => <p key={i} className="small">{p.text} {p.cites.map((c: number) => <sup key={c}>[{c}]</sup>)}</p>)}
    <ol className="tiny mute">{x.sources.map((s: any) => <li key={s.n} value={s.n}>{s.url ? <a href={s.url} target="_blank" rel="noopener noreferrer">{s.label}</a> : s.label}</li>)}</ol>
    <div className="tiny faint">AI draft from public records{x.created_at ? `, ${when(x.created_at)}` : ''}. Check the sources before you rely on it.</div></article>;
}
function StocksW({ symbols }: { symbols?: string }) {
  const { data, err } = useData<any>(`/api/explore/stocks${symbols ? `?symbols=${encodeURIComponent(symbols)}` : ''}`); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  if (!data.connected) return <Msg>{data.note}</Msg>;
  return <table className="log"><thead><tr><th>Symbol</th><th className="n">Close</th><th className="n">Change</th><th>Day</th></tr></thead><tbody>{data.prices.map((p: any) => <tr key={p.symbol}><td>{p.symbol}</td><td className="n">{Number(p.close).toFixed(2)}</td><td className="n">{p.change_pct != null ? `${Number(p.change_pct).toFixed(1)}%` : ''}</td><td>{p.day}</td></tr>)}</tbody></table>;
}

function FleetMap({ yard }: { yard?: string }) {
  const { data, err } = useTeam(); const el = useRef<HTMLDivElement>(null);
  const trucks = useMemo(() => (data?.trucks ?? []).filter((t: any) => t.position && match(t.yard, yard)), [data, yard]);
  useEffect(() => {
    if (!el.current || !trucks.length) return;
    const map = makeMap(el.current, 'road', [trucks[0].position.lon, trucks[0].position.lat], 8);
    const b = new maplibregl.LngLatBounds();
    for (const t of trucks) {
      b.extend([t.position.lon, t.position.lat]);
      const dot = document.createElement('div'); dot.className = `truck-dot ${t.state.replace(/\W+/g, '-')}`; dot.title = `${t.unit_no}: ${t.state}`;
      new maplibregl.Marker({ element: dot }).setLngLat([t.position.lon, t.position.lat])
        .setPopup(new maplibregl.Popup({ offset: 10 }).setText(`${t.unit_no} · ${t.state}${t.job ? ` · ${t.job.number} ${t.job.customer ?? ''}` : ''}${t.crew.length ? ` · ${t.crew.map((c: any) => c.name).join(', ')}` : ''}`)).addTo(map);
    }
    map.on('load', () => map.fitBounds(b, { padding: 40, maxZoom: 11, duration: 0 }));
    return () => map.remove();
  }, [trucks]);
  if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  if (!trucks.length) return <Msg>No truck positions yet. Connect GPS, or positions come in as crews clock in.</Msg>;
  return <div><div ref={el} className="dash-map" role="img" aria-label={`Map of ${trucks.length} trucks`} /><div className="row wrap tiny mute" style={{ padding: '8px 12px' }}>{Object.entries(data.counts.trucks).map(([k, v]) => <span key={k}><span className={`truck-dot inline ${k.replace(/\W+/g, '-')}`} /> {k} {v as number}</span>)}</div></div>;
}
function FleetW({ yard, status }: { yard?: string; status?: string }) {
  const { data, err } = useTeam(); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  const rows = data.trucks.filter((t: any) => match(t.yard, yard) && match(t.state, status));
  if (!rows.length) return <Msg>No trucks match.</Msg>;
  return <div className="scroll-x"><table className="log"><thead><tr><th>Truck</th><th>Now</th><th>Job</th><th>Crew</th></tr></thead><tbody>{rows.map((t: any) => <tr key={t.id}><td><b>{t.unit_no}</b><div className="tiny mute">{t.type} · {t.yard ?? ''}</div></td><td><span className={`pill ${STATE_PILL[t.state] ?? ''}`}>{t.state}</span></td><td className="small">{t.job ? <>{t.job.number} {t.job.customer}<div className="tiny mute">{t.job.lsd ?? ''} {t.job.start?.slice(11, 16)}–{t.job.end?.slice(11, 16)}</div></> : <span className="faint">None</span>}</td><td className="small">{t.crew.map((c: any) => c.name).join(', ') || <span className="faint">None</span>}</td></tr>)}</tbody></table></div>;
}
function PeopleW({ yard, status }: { yard?: string; status?: string }) {
  const { data, err } = useTeam(); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  const order = ['check-in overdue', 'on shift', 'booked today', 'done for the day', 'not booked', 'off'];
  const rows = data.people.filter((p: any) => match(p.yard, yard) && match(p.state, status)).sort((a: any, b: any) => order.indexOf(a.state) - order.indexOf(b.state));
  if (!rows.length) return <Msg>No one matches.</Msg>;
  return <div className="scroll-x"><table className="log"><thead><tr><th>Person</th><th>Now</th><th>Today</th></tr></thead><tbody>{rows.map((p: any) => <tr key={p.id}><td><b>{p.name}</b><div className="tiny mute">{p.position}{p.on_call ? ' · on call' : ''}</div></td><td><span className={`pill ${STATE_PILL[p.state] ?? ''}`}>{p.state}</span>{p.clock && <div className="tiny mute">{p.clock.action} {when(p.clock.at)}</div>}</td><td className="small">{p.today ? <>{p.today.unit} · {p.today.job} {p.today.customer}</> : <span className="faint">Not booked</span>}</td></tr>)}</tbody></table></div>;
}
function JourneysW() {
  const { data, err } = useTeam(); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  const rows = data.people.filter((p: any) => p.journey).sort((a: any, b: any) => Number(b.journey.overdue) - Number(a.journey.overdue));
  if (!rows.length) return <Msg>No one is out on a journey right now.</Msg>;
  return <ul className="dash-list">{rows.map((p: any) => <li key={p.id}><b>{p.name} {p.journey.overdue && <span className="pill red">check-in overdue</span>}</b><span className="small mute">{p.journey.status.replace(/_/g, ' ')} · {p.journey.to}{p.journey.next_due_at ? ` · next check-in ${when(p.journey.next_due_at)}` : ''}</span></li>)}</ul>;
}
function BoardW() {
  const { data, err } = useTeam(); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  const jobs = data.trucks.filter((t: any) => t.job).sort((a: any, b: any) => String(a.job.start).localeCompare(String(b.job.start)));
  if (!jobs.length) return <Msg>Nothing booked today.</Msg>;
  return <ul className="dash-list">{jobs.map((t: any) => <li key={t.id}><b>{t.job.start?.slice(11, 16)} {t.job.number ? `${t.job.number} · ${t.job.customer ?? ''}` : (t.job.title || 'Booked, no job')}</b><span className="small mute">{[t.unit_no, t.job.number ? t.job.title : '', t.crew.map((c: any) => c.name).join(', ') || 'no crew yet'].filter(Boolean).join(' · ')}</span></li>)}</ul>;
}
function ApprovalsW() {
  const { data, err } = useData<any>('/api/ops/tickets?status=submitted'); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  if (!data.tickets.length) return <Msg>No tickets waiting.</Msg>;
  return <ul className="dash-list">{data.tickets.slice(0, 8).map((t: any) => <li key={t.id}><a href={`/tickets/${t.id}`}><b>{t.number}</b></a><span className="small mute">{t.customer} · {t.unit_no ?? ''} · {t.work_date} · ${fmtInt(Math.round(t.total))}</span></li>)}{data.tickets.length > 8 && <li className="small mute">and {data.tickets.length - 8} more</li>}</ul>;
}
function SafetyW() {
  const { data, err } = useData<any>('/api/ops/safety/facts'); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  return <div className="stack" style={{ gap: 8 }}><div className="dash-kpis"><div><div className="eyebrow">Hazard assessments, 30 days</div><b>{data.flhaRate30 ?? 0}%</b></div><div><div className="eyebrow">Open reports</div><b>{data.openReports?.length ?? 0}</b></div></div>
    <ul className="dash-list">{(data.openReports ?? []).slice(0, 5).map((r: any) => <li key={r.id}><a href={`/safety/${r.id}`}><b>{r.number}</b></a><span className="small mute">{r.title}</span></li>)}</ul></div>;
}
function RevenueW() {
  const { data, err } = useData<any>('/api/ops/finance/summary'); if (err) return <Msg>{err}</Msg>; if (!data) return <Msg>Loading</Msg>;
  const late = (data.ar?.aging ?? []).filter((a: any) => a.key !== 'current').reduce((n: number, a: any) => n + a.amount, 0);
  return <div className="dash-kpis"><div><div className="eyebrow">Revenue, {data.range.label.toLowerCase()}</div><b>${fmtInt(data.revenue.total)}</b></div><div><div className="eyebrow">Owed to us</div><b>${fmtInt(data.ar.total)}</b></div><div><div className="eyebrow">Past due</div><b>${fmtInt(late)}</b></div></div>;
}
