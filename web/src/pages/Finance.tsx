// Finance: what we made, on what, who owes us and what's coming, on one screen; every figure opens to its records.
import { useEffect, useState, type ReactNode } from 'react';
import { api, fmtInt } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta, can, plural } from '../ops';
import { openAsk } from '../ask';

const $ = (n: number | null | undefined) => n == null ? '–' : `${n < 0 ? '−' : ''}$${fmtInt(Math.abs(Math.round(n)))}`;
const $k = (n: number) => Math.abs(n) >= 100000 ? `${n < 0 ? '−' : ''}$${fmtInt(Math.round(Math.abs(n) / 1000))}k` : $(n);
const pct = (a: number, b: number) => b ? Math.round((a - b) / b * 100) : null;
const MON = (m: string) => new Date(m + '-15T12:00:00Z').toLocaleDateString('en-CA', { month: 'short', timeZone: 'UTC' });
const PRESETS: [string, string][] = [['30d', 'Last 30 days'], ['month', 'This month'], ['last_month', 'Last month'], ['90d', '90 days'], ['ytd', 'Year to date'], ['12m', '12 months']];
const qs = () => new URLSearchParams(location.search);

export default function Finance({ tab: tab0 }: { tab?: string }) {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [tab, setTab] = useState(tab0 ?? qs().get('tab') ?? 'overview');
  const [preset, setPreset] = useState(qs().get('preset') ?? (qs().get('from') ? '' : '30d'));
  const custom = !preset && qs().get('from') ? `&from=${qs().get('from')}&to=${qs().get('to')}` : '';
  const rq = preset && preset !== '30d' ? `&preset=${preset}` : custom;
  if (!meta) return null;
  if (!can(meta, 'finance')) return <div className="empty"><h1>Finance</h1><p>Owners and the office see the company's numbers.</p></div>;
  const tabs: [string, string][] = [['overview', 'Overview'], ['profit', 'Profit'], ['forecast', 'Forecast'], ['ar', 'Owed to us'], ['fieldcap', 'FieldCap import']];
  const pick = (k: string) => { setTab(k); history.replaceState(null, '', k === 'profit' ? '/finance/profit' : k === 'fieldcap' ? '/finance/fieldcap' : `/finance${k === 'overview' ? '' : `?tab=${k}`}`); };
  return (
    <>
      <div className="head">
        <div><div className="eyebrow">{meta.company.name}</div><h1 style={{ marginTop: 6 }}>Finance</h1><p>From field tickets, invoices, timesheets, card fuel and supplier costs. Every number opens to the records under it.</p></div>
        <button className="btn ghost" onClick={() => openAsk('Which trucks lost money last month, and why?')}>Ask</button>
      </div>
      <div className="filters scroll-m">
        <div className="seg">{tabs.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => pick(k)}>{l}</button>)}</div>
        <span className="sp" />
        {['overview', 'profit'].includes(tab) && <select className="input sm" style={{ width: 'auto' }} value={preset || 'custom'} onChange={e => setPreset(e.target.value)} aria-label="Period">{PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}{!preset && <option value="custom">{qs().get('from')} to {qs().get('to')}</option>}</select>}
      </div>
      {tab === 'overview' && <Overview rq={rq} go={go} onTab={pick} />}
      {tab === 'profit' && <Profit rq={rq} />}
      {tab === 'forecast' && <Forecast />}
      {tab === 'ar' && <Receivables />}
      {tab === 'fieldcap' && <FieldCap />}
    </>
  );
}

function Kpi({ label, v, sub, onClick, tone }: { label: string; v: string; sub: ReactNode; onClick?: () => void; tone?: string }) {
  return <button className="sheet stat kpi-card" onClick={onClick}><div className="eyebrow">{label}</div><div className="v" style={tone ? { color: `var(--${tone})` } : undefined}>{v}</div><div className="d">{sub}</div></button>;
}

function Overview({ rq, go, onTab }: { rq: string; go: (to: string) => void; onTab: (k: string) => void }) {
  const [s, setS] = useState<any>(null), [f, setF] = useState<any>(null), [p, setP] = useState<any>(null);
  useEffect(() => {
    setS(null); setP(null);
    api(`/api/ops/finance/summary?x=1${rq}`).then(setS).catch(e => toast(e.message));
    api(`/api/ops/finance/profit?by=unit${rq}`).then(setP).catch(e => toast(e.message));
  }, [rq]);
  useEffect(() => { api('/api/ops/finance/forecast').then(setF).catch(e => toast(e.message)); }, []);
  const ch = s ? pct(s.revenue.total, s.revenue.previous) : null;
  const late60 = s ? s.ar.aging.filter((a: any) => ['d60', 'd90', 'd90p'].includes(a.key)).reduce((n: number, a: any) => n + a.amount, 0) : 0;
  return (
    <>
      <div className="grid g4 home-kpis">
        <Kpi label={`Revenue · ${s?.range.label.toLowerCase() ?? ''}`} v={s ? $k(s.revenue.total) : '–'} sub={s ? <>{plural(s.revenue.tickets, 'ticket')} before GST{ch != null ? ` · ${ch >= 0 ? 'up' : 'down'} ${Math.abs(ch)}% on the period before` : ''}</> : ''} onClick={() => onTab('profit')} />
        <Kpi label="Profit after all costs" v={p ? $k(p.totals.profit) : '–'} tone={p && p.totals.profit < 0 ? 'red' : undefined} sub={p ? `${p.totals.margin ?? '–'}% margin · ${p.rows.filter((r: any) => r.profit < 0).length} trucks losing money` : ''} onClick={() => onTab('profit')} />
        <Kpi label="Owed to us" v={s ? $k(s.ar.total) : '–'} sub={s ? `${s.ar.dso ?? '–'} days of revenue (DSO)${late60 ? ` · ${$k(late60)} over 60 days late` : ''}` : ''} onClick={() => onTab('ar')} tone={late60 ? 'amber' : undefined} />
        <Kpi label="Next 30 days" v={f ? $k(f.next30.expected) : '–'} sub={f ? `likely ${$k(f.next30.low)}–${$k(f.next30.high)} · ${$k(f.next30.booked)} booked` : ''} onClick={() => onTab('forecast')} />
      </div>
      {!s ? <Skeleton rows={8} /> : <>
        <div className="sheet" style={{ marginTop: 14 }}>
          <div className="sheet-h"><h2>Revenue by month</h2><span className="tiny mute">before GST · last 12 months</span></div>
          <div className="sheet-b"><MonthBars months={s.revenue.months} /></div>
        </div>
        <div className="grid g3" style={{ marginTop: 14, alignItems: 'start' }}>
          <Ranked title="By customer" rows={s.revenue.by_customer} total={s.revenue.total} onPick={r => go(`/customers/${encodeURIComponent(r.key)}`)} />
          <Ranked title="By service line" rows={s.revenue.by_service} total={s.revenue.total} />
          <Ranked title="By truck" rows={s.revenue.by_unit} total={s.revenue.total} onPick={r => go(`/finance/profit?by=unit&open=${encodeURIComponent(r.key)}`)} />
        </div>
        <div className="grid g2" style={{ marginTop: 14, alignItems: 'start' }}>
          <Aging s={s} />
          {f ? <Drivers f={f} /> : <Skeleton rows={4} />}
        </div>
        <p className="tiny mute" style={{ marginTop: 12 }}>{s.method}{s.revenue.from_fieldcap ? ` ${$(s.revenue.from_fieldcap)} of this period came from FieldCap.` : ''}{s.revenue.not_customer_approved.tickets ? ` Includes ${plural(s.revenue.not_customer_approved.tickets, 'ticket')} (${$(s.revenue.not_customer_approved.amount)}) not yet approved by the customer.` : ''}</p>
      </>}
    </>
  );
}

function MonthBars({ months }: { months: any[] }) {
  const max = Math.max(1, ...months.map(m => m.total));
  const W = 1000, H = 170, pad = 40, bw = (W - pad) / months.length;
  const hasFc = months.some(m => m.fieldcap > 0);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H + 22}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Revenue by month">
        {[0.5, 1].map(g => <g key={g}><line x1={pad} x2={W} y1={H - H * g * 0.92} y2={H - H * g * 0.92} stroke="var(--rule-2)" /><text x={0} y={H - H * g * 0.92 + 4} fontSize="10" fill="var(--faint)">{$k(max * g)}</text></g>)}
        <line x1={pad} x2={W} y1={H} y2={H} stroke="var(--rule)" />
        {months.map((m, i) => {
          const h = m.total / max * H * 0.92, hf = m.fieldcap / max * H * 0.92, x = pad + i * bw + bw * 0.18, w = bw * 0.64;
          return <g key={m.month}><title>{`${MON(m.month)} ${m.month.slice(0, 4)}: ${$(m.total)} from ${m.tickets} tickets${m.fieldcap ? ` (${$(m.fieldcap)} from FieldCap)` : ''}`}</title>
            <rect x={pad + i * bw} y={0} width={bw} height={H} fill="transparent" />
            {h > 0 && <rect x={x} y={H - h} width={w} height={Math.max(0, h - hf - (hf ? 2 : 0))} rx={3} fill="var(--ink)" />}
            {hf > 0 && <rect x={x} y={H - hf} width={w} height={hf} fill="url(#fc)" stroke="var(--ink-2)" strokeWidth="1" />}
            <text x={x + w / 2} y={H + 15} textAnchor="middle" fontSize="11" fill="var(--mute)">{MON(m.month)}{i === months.length - 1 ? ' to date' : ''}</text></g>;
        })}
        <defs><pattern id="fc" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="var(--sheet)" /><line x1="0" y1="0" x2="0" y2="6" stroke="var(--ink-2)" strokeWidth="2" /></pattern></defs>
      </svg>
      {hasFc && <div className="row tiny mute" style={{ gap: 14, marginTop: 6 }}><span><i className="swatch" style={{ background: 'var(--ink)' }} /> Service Road Ops tickets</span><span><i className="swatch hatch" /> FieldCap import</span></div>}
    </div>
  );
}

function Ranked({ title, rows, total, onPick }: { title: string; rows: any[]; total: number; onPick?: (r: any) => void }) {
  const [all, setAll] = useState(false);
  const list = all ? rows : rows.slice(0, 6);
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>{title}</h2><span className="tiny mute">{rows.length}</span></div>
      {!rows.length ? <div className="sheet-b small mute">Nothing in this period.</div> : <div>
        {list.map(r => <div key={r.key} className={`hrow ${onPick ? 'click' : ''}`} onClick={() => onPick?.(r)}>
          <div style={{ minWidth: 0, flex: 1 }}><div className="small" style={{ fontWeight: 550 }}>{r.label}</div><div className="meter" style={{ marginTop: 5 }}><i style={{ width: `${Math.round(r.amount / Math.max(1, rows[0].amount) * 100)}%` }} /></div></div>
          <div style={{ textAlign: 'right', flex: 'none' }}><div className="small mono">{$(r.amount)}</div><div className="tiny mute">{total ? Math.round(r.amount / total * 100) : 0}% · {r.tickets}</div></div>
        </div>)}
        {rows.length > 6 && <button className="btn ghost sm" style={{ margin: 10 }} onClick={() => setAll(!all)}>{all ? 'Fewer' : `All ${rows.length}`}</button>}
      </div>}
    </div>
  );
}

function Aging({ s }: { s: any }) {
  const { go } = useRoute();
  const tot = Math.max(1, s.ar.total);
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Who owes us</h2><span className="tiny mute">{$(s.ar.total)} incl. GST · {plural(s.ar.invoices, 'invoice')}</span></div>
      <div className="sheet-b stack" style={{ gap: 10 }}>
        <div className="aging">{s.ar.aging.map((a: any, i: number) => <div key={a.key} title={`${a.label}: ${$(a.amount)} (${a.invoices} invoices)`} style={{ flex: a.amount / tot || 0.0001, background: ['var(--rule)', 'var(--amber-bg)', 'var(--amber)', 'var(--red-bg)', 'var(--red)'][i] }} />)}</div>
        <table className="log dense"><tbody>{s.ar.aging.map((a: any) => <tr key={a.key}><td className="small">{a.label}</td><td className="n small mute">{a.invoices}</td><td className="n small mono">{$(a.amount)}</td></tr>)}</tbody></table>
        <div className="small"><b>{s.ar.dso ?? '–'} days</b> of revenue sitting in unpaid invoices (DSO). <span className="mute">{s.ar.not_invoiced.tickets ? `${$(s.ar.not_invoiced.amount)} of approved work isn't invoiced yet.` : ''}</span></div>
        {s.ar.overdue.length > 0 && <div><div className="eyebrow" style={{ marginBottom: 4 }}>Biggest overdue</div>{s.ar.overdue.slice(0, 4).map((i: any) => <div key={i.id} className="hrow click" onClick={() => go(`/invoices/${i.id}`)}><div><b className="small">{i.number}</b> <span className="small">{i.customer}</span></div><div style={{ textAlign: 'right' }}><div className="small mono">{$(i.total)}</div><div className="tiny" style={{ color: i.days_late > 60 ? 'var(--red)' : 'var(--amber)' }}>{i.days_late} days late</div></div></div>)}</div>}
      </div>
    </div>
  );
}

function Drivers({ f }: { f: any }) {
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>What's coming</h2><Link to="/finance?tab=forecast" className="tiny">Forecast</Link></div>
      <div className="sheet-b stack" style={{ gap: 10 }}>
        <div className="grid g2" style={{ gap: 10 }}>
          <div><div className="eyebrow">Next 30 days</div><div className="v" style={{ fontSize: 20 }}>{$(f.next30.expected)}</div><div className="tiny mute">likely {$(f.next30.low)} to {$(f.next30.high)}</div></div>
          <div><div className="eyebrow">Cash in, 30 days</div><div className="v" style={{ fontSize: 20 }}>{$(f.cash.next30)}</div><div className="tiny mute">from invoices and approved tickets</div></div>
        </div>
        <div className="eyebrow">The three drivers</div>
        {f.drivers.map((d: any, i: number) => <div key={i} className="small"><b>{d.label}.</b> <span className="ink-2">{d.detail}</span></div>)}
      </div>
    </div>
  );
}

// ---------------- profit ----------------
const BY: [string, string][] = [['unit', 'By truck'], ['job', 'By job'], ['customer', 'By customer']];
function Profit({ rq }: { rq: string }) {
  const { meta } = useMeta();
  const [by, setBy] = useState(qs().get('by') ?? 'unit');
  const [d, setD] = useState<any>(null);
  const [open, setOpen] = useState<string | null>(qs().get('open'));
  const [sort, setSort] = useState<'profit' | 'revenue' | 'margin'>('profit');
  useEffect(() => { setD(null); api(`/api/ops/finance/profit?by=${by}${rq}`).then(setD).catch(e => toast(e.message)); }, [by, rq]);
  const rows = d ? [...d.rows].sort((a: any, b: any) => sort === 'profit' ? a.profit - b.profit : sort === 'revenue' ? b.revenue - a.revenue : (a.margin ?? -999) - (b.margin ?? -999)) : [];
  return (
    <>
      <div className="filters">
        <div className="seg">{BY.map(([k, l]) => <button key={k} className={by === k ? 'on' : ''} onClick={() => { setBy(k); setOpen(null); }}>{l}</button>)}</div>
        <span className="sp" />
        <div className="seg">{([['profit', 'Worst first'], ['revenue', 'Biggest'], ['margin', 'Lowest margin']] as const).map(([k, l]) => <button key={k} className={sort === k ? 'on' : ''} onClick={() => setSort(k)}>{l}</button>)}</div>
      </div>
      {!d ? <Skeleton rows={10} /> : <>
        <div className="grid g4 home-kpis">
          <Kpi label="Revenue" v={$k(d.totals.revenue)} sub={`${d.range.label} · before GST`} />
          <Kpi label="Labour" v={$k(d.totals.labour)} sub={`${$k(d.labour_source.timesheets)} from timesheets · ${$k(d.labour_source.ticket_crew_hours)} from ticket crew hours`} />
          <Kpi label="Fuel, supplier, ownership" v={$k(d.totals.fuel + d.totals.supplier + d.totals.ownership)} sub={`fuel ${$k(d.totals.fuel)} · supplier ${$k(d.totals.supplier)} · trucks ${$k(d.totals.ownership)}`} />
          <Kpi label="Profit" v={$k(d.totals.profit)} tone={d.totals.profit < 0 ? 'red' : undefined} sub={`${d.totals.margin ?? '–'}% margin · ${rows.filter((r: any) => r.profit < 0).length} of ${rows.length} losing money`} />
        </div>
        <div className="sheet scroll-x" style={{ marginTop: 14 }}>
          <table className="log cards profit">
            <thead><tr><th>{by === 'unit' ? 'Truck' : by === 'job' ? 'Job' : 'Customer'}</th><th className="n">Revenue</th><th className="n">Labour</th><th className="n">Fuel</th><th className="n">Supplier</th><th className="n">Ownership</th><th className="n">Profit</th></tr></thead>
            <tbody>{rows.map((r: any) => <ProfitRow key={r.key} r={r} by={by} rq={rq} open={open === r.key} onOpen={() => setOpen(open === r.key ? null : r.key)} />)}</tbody>
          </table>
          {!rows.length && <div className="empty">No tickets in this period.</div>}
        </div>
        {d.notes.length > 0 && <div className="sheet" style={{ marginTop: 14 }}><div className="sheet-b small stack" style={{ gap: 4 }}>{d.notes.map((n: string, i: number) => <div key={i}>{n}</div>)}</div></div>}
        <p className="tiny mute" style={{ marginTop: 12 }}>{d.method}</p>
        {by === 'unit' && meta?.role === 'owner' && <DailyCosts />}
      </>}
    </>
  );
}

function ProfitRow({ r, by, rq, open, onOpen }: { r: any; by: string; rq: string; open: boolean; onOpen: () => void }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => { if (open && !d) api(`/api/ops/finance/profit/${by}/${encodeURIComponent(r.key)}?x=1${rq}`).then(setD).catch(e => toast(e.message)); }, [open]);
  useEffect(() => { if (open) document.getElementById(`pr-${r.key}`)?.scrollIntoView({ block: 'nearest' }); }, [open]);
  return <>
    <tr id={`pr-${r.key}`} className="click" onClick={onOpen}>
      <td><b>{r.label}</b>{r.sub && <span className="tiny mute"> {r.sub}</span>}{r.notes?.length > 0 && <div className="tiny" style={{ color: r.profit < 0 ? 'var(--red)' : 'var(--mute)' }}>{r.notes.join(' · ')}</div>}</td>
      <td className="n" data-l="Revenue">{$(r.revenue)}</td><td className="n" data-l="Labour">{$(r.labour)}</td><td className="n" data-l="Fuel">{$(r.fuel)}</td><td className="n" data-l="Supplier">{$(r.supplier)}</td><td className="n" data-l="Ownership">{$(r.ownership)}</td>
      <td className="n"><b style={{ color: r.profit < 0 ? 'var(--red)' : 'var(--ink)' }}>{$(r.profit)}</b><div className="tiny mute">{r.margin != null ? `${r.margin}%` : ''}</div></td>
    </tr>
    {open && <tr className="detail"><td colSpan={7}>{!d ? <Skeleton rows={3} /> : <Detail d={d} />}</td></tr>}
  </>;
}

function Detail({ d }: { d: any }) {
  const { go } = useRoute();
  return (
    <div className="grid g2" style={{ gap: 14, alignItems: 'start' }}>
      <div><div className="eyebrow" style={{ marginBottom: 4 }}>Tickets ({d.tickets.length})</div>
        {d.tickets.slice(0, 12).map((t: any) => <div key={t.id} className={`hrow ${t.src === 'app' ? 'click' : ''}`} onClick={() => t.src === 'app' && go(`/tickets/${t.id}`)}><div className="small"><b>{t.number}</b> {t.date} <span className="mute">{by(d) !== 'unit' ? t.unit_no : t.customer}{t.src === 'fieldcap' ? ' · FieldCap' : ''}</span></div><div className="small mono">{$(t.revenue)}</div></div>)}
        {d.tickets.length > 12 && <div className="tiny mute">and {d.tickets.length - 12} more</div>}
      </div>
      <div className="stack" style={{ gap: 10 }}>
        {d.costs.length > 0 && <div><div className="eyebrow" style={{ marginBottom: 4 }}>Supplier costs ({d.costs.length})</div>{d.costs.slice(0, 8).map((c: any) => <div key={c.id} className="hrow"><div className="small"><b>{c.vendor}</b> {c.date} <span className="mute">{c.description}</span>{!c.counted && <span className="tiny mute"> · same as a card charge, counted once</span>}</div><div className="small mono">{$(c.amount)}</div></div>)}</div>}
        {d.fuel.length > 0 && <div><div className="eyebrow" style={{ marginBottom: 4 }}>Card fuel ({d.fuel.length}) · {$(d.fuel.reduce((n: number, f: any) => n + f.amount, 0))} before GST</div>{d.fuel.slice(0, 5).map((f: any) => <div key={f.id} className="hrow"><div className="small">{f.when.replace('T', ' ')} <span className="mute">{f.merchant}{f.litres ? ` · ${f.litres} L` : ''}</span></div><div className="small mono">{$(f.amount)}</div></div>)}<Link to="/spend" className="tiny">All card spend</Link></div>}
        {d.labour.length > 0 && <div className="small mute">{d.labour.length} timesheet lines, {Math.round(d.labour.reduce((n: number, l: any) => n + l.hours, 0))} h. <Link to="/timesheets">Timesheets</Link></div>}
        {d.daily_cost != null && <div className="small mute">Ownership: ${d.daily_cost} a day, every calendar day.</div>}
      </div>
    </div>
  );
}
const by = (d: any) => d.by;

function DailyCosts() {
  const [d, setD] = useState<any>(null); const [busy, setBusy] = useState('');
  const load = () => api('/api/ops/finance/daily-costs').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  async function save(id: string, v: string) { setBusy(id); try { await api(`/api/ops/finance/daily-costs/${id}`, { method: 'PUT', json: { daily_cost: v === '' ? null : Number(v) } }); toast('Saved'); load(); } catch (e: any) { toast(e.message); } finally { setBusy(''); } }
  if (!d) return null;
  return (
    <details className="sheet" style={{ marginTop: 14 }}>
      <summary className="sheet-h" style={{ cursor: 'pointer' }}><h2>Truck daily ownership cost</h2><span className="tiny mute">payment or depreciation, insurance, registration · owner only</span></summary>
      <div className="sheet-b daily-costs">{d.units.map((u: any) => <label key={u.id} className="field"><span className="small"><b>{u.unit_no}</b> <span className="mute">{u.label}</span></span><input className="input sm mono" inputMode="decimal" defaultValue={u.daily_cost ?? ''} placeholder="not set" disabled={busy === u.id} onBlur={e => { if (e.target.value !== String(u.daily_cost ?? '')) save(u.id, e.target.value); }} /></label>)}</div>
    </details>
  );
}

// ---------------- forecast ----------------
function Forecast() {
  const [f, setF] = useState<any>(null);
  useEffect(() => { api('/api/ops/finance/forecast').then(setF).catch(e => toast(e.message)); }, []);
  if (!f) return <Skeleton rows={8} />;
  const max = Math.max(1, ...f.weekly.map((w: any) => w.high));
  const W = 1000, H = 190, pad = 40, bw = (W - pad) / f.weekly.length;
  return (
    <>
      <div className="grid g4 home-kpis">
        <Kpi label="Next 30 days" v={$k(f.next30.expected)} sub={`likely ${$k(f.next30.low)}–${$k(f.next30.high)}`} />
        <Kpi label="Next 90 days" v={$k(f.next90.expected)} sub={`likely ${$k(f.next90.low)}–${$k(f.next90.high)}`} />
        <Kpi label="Booked on the board" v={$k(f.next30.booked)} sub={`next 30 days · ${f.next30.utilization_booked}% of truck hours booked`} />
        <Kpi label="Cash in" v={$k(f.cash.next30)} sub={`next 30 days incl. GST · ${$k(f.cash.days31_90)} in days 31–90`} />
      </div>
      <div className="grid g2" style={{ marginTop: 14, alignItems: 'start' }}>
        <div className="sheet">
          <div className="sheet-h"><h2>Week by week</h2><span className="tiny mute">13 weeks · before GST</span></div>
          <div className="sheet-b">
            <svg viewBox={`0 0 ${W} ${H + 22}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Weekly forecast">
              <line x1={pad} x2={W} y1={H} y2={H} stroke="var(--rule)" />
              <text x={0} y={12} fontSize="10" fill="var(--faint)">{$k(max)}</text>
              {f.weekly.map((w: any, i: number) => { const x = pad + i * bw + bw * 0.2, bwid = bw * 0.6, y = (v: number) => H - v / max * (H - 8); return <g key={w.week}>
                <title>{`Week of ${w.week}: expected ${$(w.expected)} (likely ${$(w.low)}–${$(w.high)}), booked ${$(w.booked)}`}</title>
                <rect x={pad + i * bw} y={0} width={bw} height={H} fill="transparent" />
                <rect x={x} y={y(w.expected)} width={bwid} height={H - y(w.expected)} rx={3} fill="var(--rule)" />
                {w.booked > 0 && <rect x={x} y={y(w.booked)} width={bwid} height={H - y(w.booked)} rx={3} fill="var(--ink)" />}
                <line x1={x + bwid / 2} x2={x + bwid / 2} y1={y(w.high)} y2={y(w.low)} stroke="var(--ink-2)" strokeWidth="2" />
                {i % 2 === 0 && <text x={x + bwid / 2} y={H + 15} textAnchor="middle" fontSize="10.5" fill="var(--mute)">{w.week.slice(5)}</text>}
              </g>; })}
            </svg>
            <div className="row tiny mute" style={{ gap: 14, marginTop: 6 }}><span><i className="swatch" style={{ background: 'var(--ink)' }} /> Booked</span><span><i className="swatch" style={{ background: 'var(--rule)' }} /> Expected</span><span>│ likely range</span></div>
          </div>
        </div>
        <div className="stack" style={{ gap: 14 }}>
          <Drivers f={f} />
          <div className="sheet"><div className="sheet-h"><h2>Cash expected</h2><span className="tiny mute">by each customer's payment habits</span></div>
            <div>{f.cash.invoices.slice(0, 8).map((i: any) => <div key={i.id} className="hrow"><div><b className="small">{i.number}</b> <span className="small">{i.customer}</span><div className="tiny mute">{i.usual_days_late ? `usually pays ${i.usual_days_late} days late` : 'usually pays on time'}</div></div><div style={{ textAlign: 'right' }}><div className="small mono">{$(i.total)}</div><div className="tiny mute">{i.expected}</div></div></div>)}</div>
          </div>
        </div>
      </div>
      <p className="tiny mute" style={{ marginTop: 12 }}>{f.method}</p>
    </>
  );
}

// ---------------- receivables ----------------
function Receivables() {
  const [s, setS] = useState<any>(null); const { go } = useRoute();
  useEffect(() => { api('/api/ops/finance/summary').then(setS).catch(e => toast(e.message)); }, []);
  if (!s) return <Skeleton rows={8} />;
  return (
    <>
      <div className="grid g2" style={{ alignItems: 'start' }}>
        <Aging s={s} />
        <div className="sheet"><div className="sheet-h"><h2>Approved, not invoiced</h2></div><div className="sheet-b small">{s.ar.not_invoiced.tickets ? <>{plural(s.ar.not_invoiced.tickets, 'ticket')} worth {$(s.ar.not_invoiced.amount)} incl. GST are approved by the customer{s.ar.not_invoiced.approved ? `, ${s.ar.not_invoiced.approved} also by the office` : ''}. <Link to="/invoices">Make invoices</Link></> : 'Every approved ticket is invoiced.'}</div></div>
      </div>
      <div className="sheet scroll-x" style={{ marginTop: 14 }}>
        <div className="sheet-h"><h2>By customer</h2><span className="tiny mute">usual days to pay from the last year of paid invoices</span></div>
        <table className="log cards"><thead><tr><th>Customer</th><th className="n">Not due</th><th className="n">1–30</th><th className="n">31–60</th><th className="n">61–90</th><th className="n">90+</th><th className="n">Owed</th></tr></thead>
          <tbody>{s.ar.customers.map((c: any) => <tr key={c.customer_id} className="click" onClick={() => go(`/customers/${encodeURIComponent(c.customer_id)}`)}>
            <td><b>{c.customer}</b><div className="tiny mute">{c.avg_days_to_pay != null ? `pays in ${c.avg_days_to_pay} days on average${c.avg_days_late > 0 ? `, ${c.avg_days_late} late` : ''}` : 'no paid invoices yet'}</div></td>
            <td className="n" data-l="Not due">{$(c.current)}</td><td className="n" data-l="1–30">{$(c.d30)}</td><td className="n" data-l="31–60" style={c.d60 ? { color: 'var(--amber)' } : undefined}>{$(c.d60)}</td><td className="n" data-l="61–90" style={c.d90 ? { color: 'var(--red)' } : undefined}>{$(c.d90)}</td><td className="n" data-l="90+" style={c.d90p ? { color: 'var(--red)' } : undefined}>{$(c.d90p)}</td><td className="n"><b>{$(c.amount)}</b></td></tr>)}</tbody></table>
        {!s.ar.customers.length && <div className="empty">Nobody owes anything.</div>}
      </div>
      <p className="tiny mute" style={{ marginTop: 12 }}>{s.ar.dso_note} Paid status comes from invoices marked paid in the app until accounting sync is connected.</p>
    </>
  );
}

// ---------------- FieldCap ----------------
function FieldCap() {
  const [d, setD] = useState<any>(null); const [pv, setPv] = useState<any>(null); const [file, setFile] = useState<{ name: string; text: string } | null>(null); const [busy, setBusy] = useState(false);
  const load = () => api('/api/ops/fieldcap').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  async function pick(f?: File) { if (!f) return; const text = await f.text(); setFile({ name: f.name, text }); setBusy(true); try { setPv(await api('/api/ops/fieldcap/import', { method: 'POST', json: { csv: text, file: f.name, preview: true } })); } catch (e: any) { toast(e.message); setFile(null); } finally { setBusy(false); } }
  async function run() { if (!file) return; setBusy(true); try { const r = await api('/api/ops/fieldcap/import', { method: 'POST', json: { csv: file.text, file: file.name } }); toast(`Imported ${r.rows}: ${r.added} new, ${r.duplicates} already in the app`); setPv(null); setFile(null); load(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  async function address() { if (d?.inbound && !confirm('Make a new address? The current one stops working.')) return; try { await api('/api/ops/fieldcap/inbound', { method: 'POST' }); load(); } catch (e: any) { toast(e.message); } }
  if (!d) return <Skeleton rows={6} />;
  return (
    <>
      <div className="grid g3 home-kpis">
        <Kpi label="FieldCap tickets" v={fmtInt(d.totals.tickets)} sub={d.totals.first ? `${d.totals.first} to ${d.totals.last}` : 'none imported yet'} />
        <Kpi label="Counted in revenue" v={$k(d.totals.amount)} sub="before GST, not already in the app" />
        <Kpi label="Already in the app" v={fmtInt(d.totals.duplicates)} sub="same customer, truck and day: counted once, the app's ticket wins" />
      </div>
      <div className="grid g2" style={{ marginTop: 14, alignItems: 'start' }}>
        <div className="sheet">
          <div className="sheet-h"><h2>Upload a FieldCap export</h2></div>
          <div className="sheet-b stack">
            <p className="small mute" style={{ margin: 0 }}>Export tickets from FieldCap as CSV (ticket number, date, customer, unit, service, hours, amount). Re-importing the same ticket number updates it.</p>
            <label className="btn ghost" style={{ alignSelf: 'start' }}>{busy ? 'Reading…' : 'Choose CSV'}<input type="file" accept=".csv,text/csv" hidden onChange={e => pick(e.target.files?.[0])} /></label>
            {pv && <div className="stack" style={{ gap: 8 }}>
              <div className="small"><b>{file?.name}</b>: {pv.rows} tickets · {pv.added} new · {pv.updated} update earlier imports · <b>{pv.duplicates} already in the app</b>{pv.skipped ? ` · ${pv.skipped} rows skipped (no date, customer or amount)` : ''}</div>
              {pv.unknown_customers.length > 0 && <div className="small" style={{ color: 'var(--amber)' }}>Customers not matched (imported under the FieldCap name): {pv.unknown_customers.join(', ')}</div>}
              <div className="scroll-x" style={{ maxHeight: 260 }}><table className="log dense"><thead><tr><th>Ticket</th><th>Date</th><th>Customer</th><th>Unit</th><th className="n">Amount</th><th>What happens</th></tr></thead><tbody>{pv.preview.slice(0, 50).map((r: any, i: number) => <tr key={i}><td className="mono small">{r.ticket_no}</td><td className="small">{r.date}</td><td className="small">{r.customer}{!r.matched_customer && ' (new)'}</td><td className="small mono">{r.unit}</td><td className="n small">{$(r.amount)}</td><td className="small mute">{r.action}</td></tr>)}</tbody></table></div>
              <div className="row"><button className="btn" onClick={run} disabled={busy}>{busy ? 'Importing…' : `Import ${pv.rows} tickets`}</button><button className="btn ghost" onClick={() => { setPv(null); setFile(null); }}>Cancel</button></div>
            </div>}
          </div>
        </div>
        <div className="sheet">
          <div className="sheet-h"><h2>By email, automatically</h2></div>
          <div className="sheet-b stack">
            <p className="small mute" style={{ margin: 0 }}>Have FieldCap's scheduled ticket export (or anyone) email the CSV to the company's import address. An email relay forwards the attachment to this private link and it imports on arrival; owners and the office get a notification.</p>
            {d.inbound ? <><input className="input mono sm" readOnly value={d.inbound.url} onFocus={e => e.target.select()} /><div className="row"><button className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(d.inbound.url); toast('Copied'); }}>Copy</button>{d.can_manage && <button className="btn ghost sm" onClick={address}>Make a new link</button>}</div></> : d.can_manage ? <button className="btn ghost" style={{ alignSelf: 'start' }} onClick={address}>Create the import link</button> : <p className="small">An owner can create the import link.</p>}
          </div>
        </div>
      </div>
      <div className="sheet scroll-x" style={{ marginTop: 14 }}>
        <div className="sheet-h"><h2>Imports</h2></div>
        {!d.batches.length ? <div className="empty">Nothing imported yet.</div> : <table className="log cards"><thead><tr><th>File</th><th>When</th><th className="n">Tickets</th><th className="n">New</th><th className="n">Already in app</th></tr></thead>
          <tbody>{d.batches.map((b: any) => <tr key={b.id}><td><b className="small">{b.file || 'CSV'}</b><div className="tiny mute">{b.source === 'email' ? `by email${b.from_addr ? ` from ${b.from_addr}` : ''}` : `uploaded by ${b.created_by}`}{b.note ? ` · ${b.note}` : ''}</div></td><td className="small">{new Date(b.created_at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td><td className="n" data-l="Tickets">{b.rows}</td><td className="n" data-l="New">{b.added}</td><td className="n" data-l="In app">{b.duplicates}</td></tr>)}</tbody></table>}
      </div>
    </>
  );
}
