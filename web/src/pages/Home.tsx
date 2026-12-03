// The owner's home: the whole business on one screen, with what needs a decision today at the top.
import { useEffect, useState, type ReactNode } from 'react';
import { api, fmtInt } from '../api';
import { Link, useRoute, useSession, toast, Skeleton } from '../ui';
import { useMeta, dayLabel, plural } from '../ops';
import { md, openAsk } from '../ask';
import { SafetyCard } from './Safety';
import { FollowUpsCard } from './Accounts';

const money = (n: number) => { const s = n < 0 ? '−' : '', a = Math.abs(n); return a >= 10000 ? `${s}$${Math.round(a / 1000)}k` : `${s}$${fmtInt(Math.round(a))}`; };

export default function Home() {
  const { meta } = useMeta();
  const { user } = useSession();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  const load = () => api('/api/ops/home').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  async function writeBrief() {
    setBriefBusy(true);
    try { const b = await api('/api/ops/home/brief', { method: 'POST' }); setD((x: any) => ({ ...x, brief: b })); } catch (e: any) { toast(e.message); } finally { setBriefBusy(false); }
  }
  useEffect(() => { if (d && !d.brief && !briefBusy) writeBrief(); }, [d?.today]);
  if (!meta) return null;
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const bill = d?.billing;
  const sf = d?.safety;
  const tm = d?.time;
  const issues = d ? d.atRisk.length + d.trucks.down.length + d.compliance.expired.length + d.compliance.cvip.filter((c: any) => c.expired).length + (bill?.unbilled.n ? 1 : 0) + (bill?.disputed.length ?? 0) + (sf?.journeys.overdue.length ?? 0) + (sf?.missingFlha.length ? 1 : 0) + (sf?.openReports.filter((r: any) => r.kind === 'incident').length ?? 0) : 0;
  return (
    <>
      <div className="head">
        <div>
          <div className="eyebrow">{dayLabel(meta.today)} · {meta.company.name}</div>
          <h1 style={{ marginTop: 6 }}>{greet}{user?.name ? `, ${user.name.split(' ')[0]}` : ''}.</h1>
          <p>{!d ? 'Pulling today together…' : issues ? `${plural(issues, 'thing')} need a decision today. Everything else is on track.` : 'Nothing needs you today. Here is how the business is running.'}</p>
        </div>
        <button className="btn" onClick={() => openAsk()}>Ask</button>
      </div>

      <div className="sheet brief">
        <div className="sheet-h"><h2>Brief</h2><div className="row"><span className="tiny mute">{d?.brief ? `written ${new Date(d.brief.created_at).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' })} from today's records` : ''}</span><button className="btn ghost sm" onClick={writeBrief} disabled={briefBusy}>{briefBusy ? 'Writing…' : 'Refresh'}</button></div></div>
        <div className="sheet-b brief-b">{d?.brief ? md(d.brief.text) : <Skeleton rows={4} />}</div>
      </div>

      <div className="grid g4 home-kpis">
        <Kpi label="Trucks working today" v={d ? `${d.trucks.busy}/${d.trucks.total}` : '–'} sub={d ? `${d.trucks.idle.length} idle · ${d.trucks.down.length} down` : ''} onClick={() => go('/board')} bar={d ? d.trucks.busy / Math.max(1, d.trucks.total) : 0} />
        <Kpi label="Utilization" v={d ? `${d.utilization.next7}%` : '–'} sub={d ? `next 7 days booked · last 7 days ${d.utilization.past7}%` : ''} onClick={() => go('/fleet')} bar={d ? d.utilization.next7 / 100 : 0} />
        <Kpi label="Booked work · next 7 days" v={d ? money(d.revenue.next7) : '–'} sub={d ? `about, at day rates · last 7 days ${money(d.revenue.past7)}` : ''} onClick={() => go('/jobs')} />
        <Kpi label="Sales pipeline" v={d ? money(d.sales.openValue) : '–'} sub={d ? `${d.sales.open} open · won this month ${money(d.sales.wonMonth)}${d.sales.overdue ? ` · ${d.sales.overdue} follow-ups late` : ''}` : ''} onClick={() => go('/sales/pipeline')} />
      </div>

      {!d ? <Skeleton rows={8} /> : (
        <div className="grid g2" style={{ alignItems: 'start', marginTop: 14 }}>
          <div className="stack" style={{ gap: 14 }}>
            <Card title="Needs a decision today" tone={sf?.journeys.overdue.length || d.trucks.down.some((u: any) => u.needs?.length) ? 'red' : d.atRisk.length || d.trucks.down.length || bill?.unbilled.n || bill?.disputed.length || sf?.missingFlha.length ? 'amber' : 'green'} empty="Every job today and tomorrow has its trucks, and every finished job has a ticket.">
              {sf?.journeys.overdue.map((o: any) => <Row key={o.id} onClick={() => go('/safety/journeys')} left={<><b>{o.name} hasn’t checked in</b><div className="tiny mute">{o.status === 'on_site' ? 'Working at' : 'Driving to'} {o.to}{o.escalated ? ' · dispatch alerted' : ''}</div></>} right={<><span className="small">{o.minutes} min late</span><div className="tiny" style={{ color: 'var(--red)', fontWeight: 600 }}>call now</div></>} />)}
              {/* A truck that went down with work booked on it: someone is waiting, so it sits right under the safety calls. */}
              {d.trucks.down.filter((u: any) => u.needs?.length).map((u: any) => <Row key={u.id} onClick={() => go(u.needs?.length ? `/board?d=${u.needs[0].date}` : `/fleet/${u.id}`)} left={<><b>{u.unit_no}</b> down<div className="tiny mute">{u.why}</div></>} right={u.needs?.length ? <><span className="pill red">Truck</span><div className="tiny" style={{ color: 'var(--red)', fontWeight: 600 }}>{u.needs.map((n: any) => n.number).join(', ')} {u.needs.length > 1 ? 'need' : 'needs'} a truck</div></> : <span className="pill amber">Truck</span>} />)}
              {sf?.missingFlha.length > 0 && <Row onClick={() => go('/safety/flha')} left={<><b>{plural(sf.missingFlha.length, 'crew')} working with no hazard assessment</b><div className="tiny mute">{sf.missingFlha.slice(0, 4).map((m: any) => `${m.number} ${m.unit_no}`).join(' · ')}</div></>} right={<span className="pill amber">Safety</span>} />}
              {sf?.openReports.filter((r: any) => r.kind === 'incident' && r.status === 'open').map((r: any) => <Row key={r.id} onClick={() => go(`/safety/${r.id}`)} left={<><b>{r.number}</b> {r.title}<div className="tiny mute">Reported by {r.author}</div></>} right={<span className="pill red">Incident</span>} />)}
              {tm?.lastPeriod.open > 0 && !tm.lastPeriod.exported && <Row onClick={() => go(`/timesheets`)} left={<><b>Last pay period isn’t closed</b><div className="tiny mute">{tm.lastPeriod.open} day{tm.lastPeriod.open > 1 ? 's' : ''} from {tm.lastPeriod.people} {tm.lastPeriod.people > 1 ? 'people' : 'person'} not approved</div></>} right={<span className="pill amber">Payroll</span>} />}
              {bill?.unbilled.n > 0 && <Row onClick={() => go('/tickets')} left={<><b>{plural(bill.unbilled.n, 'truck')} worked with no ticket</b><div className="tiny mute">{bill.unbilled.top.map((r: any) => `${r.number} ${r.unit_no}`).join(' · ')}{bill.unbilled.n > bill.unbilled.top.length ? ' · …' : ''}</div></>} right={<><span className="small">about {money(bill.unbilled.value)}</span><div className="tiny" style={{ color: 'var(--red)', fontWeight: 600 }}>not billed</div></>} />}
              {bill?.disputed.map((x: any) => <Row key={x.id} onClick={() => go(`/tickets/${x.id}`)} left={<><b>{x.number}</b> {x.customer}<div className="tiny mute">{x.dispute_reason || 'Disputed'}</div></>} right={<span className="pill red">Disputed</span>} />)}
              {bill?.overdueInvoices.map((x: any) => <Row key={x.id} onClick={() => go(`/invoices/${x.id}`)} left={<><b>{x.number}</b> {x.customer}<div className="tiny mute">Due {x.due_date}</div></>} right={<><span className="small">{money(x.total)}</span><div className="tiny" style={{ color: 'var(--red)', fontWeight: 600 }}>overdue</div></>} />)}
              {d.atRisk.map((j: any) => <Row key={j.id} onClick={() => go(`/board?d=${j.req_date}`)} left={<><b>{j.number}</b> {j.customer}{j.priority === 'urgent' && <span className="pill red" style={{ marginLeft: 6 }}>Urgent</span>}{j.requested_by_customer_online && <span className="pill blue" style={{ marginLeft: 6 }}>Customer request</span>}<div className="tiny mute">{j.title}</div></>} right={<><span className="small">{j.req_date === d.today ? 'Today' : 'Tomorrow'} {j.req_start}</span><div className="tiny" style={{ color: 'var(--amber)', fontWeight: 600 }}>needs {plural(j.open, 'unit')}</div></>} />)}
              {d.quotes?.acceptedNotBooked.map((q: any) => <Row key={q.id} onClick={() => go(`/quotes/${q.id}`)} left={<><b>Quote {q.number} accepted</b> {q.customer}<div className="tiny mute">{q.title} · make the job</div></>} right={<span className="small">{money(q.total)}</span>} />)}
              {d.reportsAwaiting?.map((r: any) => <Row key={r.id} onClick={() => go(`/scheduled?run=${r.id}`)} left={<><b>Customer report for {r.customer}</b><div className="tiny mute">Written by AI; review it before it goes out</div></>} right={<span className="pill amber">Review</span>} />)}
              {d.trucks.down.filter((u: any) => !u.needs?.length).map((u: any) => <Row key={u.id} onClick={() => go(u.needs?.length ? `/board?d=${u.needs[0].date}` : `/fleet/${u.id}`)} left={<><b>{u.unit_no}</b> down<div className="tiny mute">{u.why}</div></>} right={u.needs?.length ? <><span className="pill red">Truck</span><div className="tiny" style={{ color: 'var(--red)', fontWeight: 600 }}>{u.needs.map((n: any) => n.number).join(', ')} {u.needs.length > 1 ? 'need' : 'needs'} a truck</div></> : <span className="pill amber">Truck</span>} />)}
            </Card>
            {tm && tm.waiting > 0 && <Card title="Timesheets" empty=""><Row onClick={() => go('/timesheets')} left={<span className="small">{plural(tm.waiting, 'day')} submitted by crews, waiting for approval</span>} right={<span className="small mute">Pay period ends in {plural(tm.daysLeft, 'day')}</span>} /></Card>}
            {bill && (bill.toReview.n + bill.readyToInvoice.n + bill.waitingOnCustomer.n > 0) && <Card title="Billing" empty="">
              {bill.toReview.n > 0 && <Row onClick={() => go('/tickets?status=signed')} left={<span className="small">{plural(bill.toReview.n, 'ticket')} approved by the customer, waiting on the office</span>} right={<span className="small">{money(bill.toReview.value)}</span>} />}
              {bill.readyToInvoice.n > 0 && <Row onClick={() => go('/invoices')} left={<span className="small">{plural(bill.readyToInvoice.n, 'ticket')} ready to invoice</span>} right={<span className="small">{money(bill.readyToInvoice.value)}</span>} />}
              {bill.waitingOnCustomer.n > 0 && <Row onClick={() => go('/tickets?status=submitted')} left={<span className="small">{plural(bill.waitingOnCustomer.n, 'ticket')} waiting on the customer{bill.waitingOnCustomer.stale ? `, ${bill.waitingOnCustomer.stale} for over 3 days` : ''}</span>} right={<span className="small mute">Tickets</span>} />}
            </Card>}
            <Card title="Compliance" tone={d.compliance.expired.length ? 'red' : d.compliance.expiring.length || d.compliance.cvip.length ? 'amber' : 'green'} empty="All tickets, CVIPs and services are current.">
              {d.compliance.expired.map((c: any, i: number) => <Row key={'e' + i} onClick={() => go(`/people/${c.person_id}`)} left={<><b>{c.person}</b><div className="tiny mute">{c.name}</div></>} right={<span className="pill red">Expired {c.date}</span>} />)}
              {d.compliance.cvip.map((c: any) => <Row key={'c' + c.id} onClick={() => go(`/fleet/${c.id}`)} left={<><b>{c.unit_no}</b><div className="tiny mute">CVIP inspection</div></>} right={<span className={`pill ${c.expired ? 'red' : 'amber'}`}>{c.date}</span>} />)}
              {d.compliance.service.map((s: any) => <Row key={'s' + s.id} onClick={() => go(`/fleet/${s.id}`)} left={<><b>{s.unit_no}</b><div className="tiny mute">Service: {s.why}</div></>} right={<span className={`pill ${s.now ? 'red' : 'amber'}`}>{s.now ? 'Overdue' : 'This week'}</span>} />)}
              {d.compliance.expiring.map((c: any, i: number) => <Row key={'x' + i} onClick={() => go(`/people/${c.person_id}`)} left={<><b>{c.person}</b><div className="tiny mute">{c.name}</div></>} right={<span className="pill amber">{c.date}</span>} />)}
            </Card>
          </div>
          <div className="stack" style={{ gap: 14 }}>
            {(d.inbox.open > 0 || d.spend.flagged.length > 0) && <Card title="Inbox and spend" tone={d.inbox.urgent.length || d.spend.flagged.length ? 'amber' : 'green'} empty="">
              {d.inbox.urgent.map((m: any) => <Row key={m.id} onClick={() => go('/inbox')} left={<><b>{m.subject}</b><div className="tiny mute">{m.from} · {m.action}</div></>} right={<span className="pill red">Urgent email</span>} />)}
              {d.inbox.open > 0 && <Row onClick={() => go('/inbox')} left={<span className="small">{d.inbox.needsReply} emails need a reply · {d.inbox.requests} requests and quotes</span>} right={<span className="small mute">Inbox</span>} />}
              {d.spend.flagged.map((x: any, i: number) => <Row key={'f' + i} onClick={() => go('/spend')} left={<><b>${x.amount.toFixed(2)}</b> {x.merchant}<div className="tiny mute">{x.person ?? 'Unknown card'} · {x.why}</div></>} right={<span className="pill amber">Card</span>} />)}
            </Card>}
            <FollowUpsCard />
            {d.finance && <Card title="Money · last 30 days" tone={d.finance.profit30?.losing.length || d.finance.over60 ? 'amber' : 'green'} empty="">
              <Row onClick={() => go('/finance')} left={<span className="small">Revenue before GST</span>} right={<><b>{money(d.finance.revenue30)}</b><div className="tiny mute">period before {money(d.finance.revenuePrev30)}</div></>} />
              {d.finance.profit30 && <Row onClick={() => go('/finance/profit')} left={<span className="small">Profit after labour, fuel, parts and trucks</span>} right={<><b style={{ color: d.finance.profit30.profit < 0 ? 'var(--red)' : undefined }}>{money(d.finance.profit30.profit)}</b><div className="tiny mute">{d.finance.profit30.margin ?? '–'}% margin</div></>} />}
              {d.finance.profit30?.losing.map((u: any) => <Row key={u.id} onClick={() => go(`/finance/profit?by=unit&open=${encodeURIComponent(u.id)}`)} left={<><b>{u.unit_no}</b> lost money<div className="tiny mute">{u.why.join(' · ') || 'costs above revenue'}</div></>} right={<span className="small" style={{ color: 'var(--red)' }}>{money(u.profit)}</span>} />)}
              <Row onClick={() => go('/finance?tab=ar')} left={<span className="small">Owed to us{d.finance.dso != null ? ` · ${d.finance.dso} days of revenue` : ''}</span>} right={<><b>{money(d.finance.ar)}</b>{d.finance.over60 > 0 && <div className="tiny" style={{ color: 'var(--amber)' }}>{money(d.finance.over60)} over 60 days late</div>}</>} />
              {d.finance.next30 && <Row onClick={() => go('/finance?tab=forecast')} left={<span className="small">Next 30 days</span>} right={<><b>about {money(d.finance.next30.expected)}</b><div className="tiny mute">likely {money(d.finance.next30.low)}–{money(d.finance.next30.high)}</div></>} />}
            </Card>}
            <SafetyCard s={sf} />
            <RoadsCard />
            <Card title="Top customers · next 7 days" empty="No booked work in the next 7 days.">
              {d.revenue.topCustomers.map((c: any) => <Row key={c.id} onClick={() => go(`/customers/${c.id}`)} left={<b>{c.name}</b>} right={<span className="small">about {money(c.value)}</span>} />)}
            </Card>
            <Card title="Trucks" empty="">
              <Row left={<span className="small">Busiest last 7 days</span>} right={<span className="small">{d.utilization.busiest.map((u: any) => `${u.unit_no} ${u.hours}h`).join(' · ')}</span>} />
              <Row left={<span className="small">Sitting idle last 7 days</span>} right={<span className="small">{d.utilization.quietest.map((u: any) => `${u.unit_no} ${u.hours}h`).join(' · ')}</span>} />
              <Row left={<span className="small">Free right now</span>} right={<span className="small">{d.trucks.idle.slice(0, 8).map((u: any) => u.unit_no).join(', ') || 'none'}</span>} />
            </Card>
            <Card title="The week" empty="">
              <Row left={<span className="small">Jobs today / this week</span>} right={<b>{d.jobs.today} / {d.jobs.thisWeek}</b>} />
              <Row left={<span className="small">Done in the last 7 days</span>} right={<b>{d.jobs.done7}</b>} />
              <Row onClick={() => go('/jobs')} left={<span className="small">Complete but not ticketed</span>} right={<b style={{ color: d.jobs.notTicketed ? 'var(--amber)' : undefined }}>{d.jobs.notTicketed}</b>} />
              <Row left={<span className="small">People off today</span>} right={<span className="small">{d.people.off.map((p: any) => p.name).join(', ') || 'nobody'}</span>} />
              <Row left={<span className="small">FieldCap tickets · 30 days</span>} right={<span className="small">{d.revenue.fieldcapTickets ? `${d.revenue.fieldcapTickets} · ${money(d.revenue.fieldcap30)}` : <Link to="/finance/fieldcap">Import an export</Link>}</span>} />
            </Card>
            <Card title="Just happened" empty="Nothing yet today.">
              {d.recent.slice(0, 7).map((e: any) => <Row key={e.id} left={<span className="small">{e.title}</span>} right={<span className="tiny mute">{new Date(e.at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>} />)}
            </Card>
          </div>
        </div>
      )}
      <p className="tiny faint" style={{ marginTop: 10 }}>Dollar figures are estimates: hours booked × each unit's day rate. They become exact once FieldCap tickets or invoices are connected.</p>
    </>
  );
}

function Kpi({ label, v, sub, onClick, bar }: { label: string; v: string; sub: string; onClick?: () => void; bar?: number }) {
  return (
    <button className="sheet stat kpi-card" onClick={onClick}>
      <div className="eyebrow">{label}</div><div className="v">{v}</div>
      {bar != null && <div className="meter" style={{ marginTop: 6 }}><i style={{ width: `${Math.min(100, Math.round(bar * 100))}%` }} /></div>}
      <div className="d">{sub}</div>
    </button>
  );
}
function Card({ title, tone, empty, children }: { title: string; tone?: string; empty: string; children: ReactNode }) {
  const kids = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>{tone && <span className="dot" style={{ background: tone === 'red' ? 'var(--red)' : tone === 'amber' ? 'var(--amber)' : 'var(--green)', marginRight: 8 }} />}{title}</h2>{kids.length > 0 && tone && <span className="tiny mute">{kids.length}</span>}</div>
      {kids.length ? <div>{kids.slice(0, 9)}</div> : <div className="sheet-b small mute">{empty}</div>}
    </div>
  );
}
/** Today's routes from Alberta 511, loaded on its own so a slow feed never holds up the page. */
function RoadsCard() {
  const { go } = useRoute();
  const [r, setR] = useState<any>(null);
  useEffect(() => { api('/api/ops/roads/report').then(setR).catch(() => setR({ routes: [] })); }, []);
  if (!r || !r.routes.length) return null;
  const bad = r.routes.filter((x: any) => x.alerts > 0);
  return (
    <Card title="Roads today" tone={bad.length ? 'amber' : 'green'} empty="">
      {bad.slice(0, 4).map((x: any) => { const c = x.conditions.find((k: any) => k.bad); const e = x.events.find((k: any) => /closure|closed|incident|collision/i.test(`${k.type} ${k.what}`)); return <Row key={x.job_id} onClick={() => go(`/jobs/${x.job_id}`)} left={<><b>{x.number}</b> {x.customer}<div className="tiny mute">{c ? `${c.road}: ${c.condition}${c.also ? `, ${c.also}` : ''}` : e ? `${e.road}: ${e.what.slice(0, 90)}` : `${x.alerts} alert${x.alerts > 1 ? 's' : ''}`}</div></>} right={<span className="pill amber">Road</span>} />; })}
      <Row onClick={() => go('/roads')} left={<span className="small">{bad.length ? `${bad.length} of ${r.routes.length} routes have alerts` : `All ${r.routes.length} routes today: ${r.routes[0]?.worst ?? 'no reports'}`}</span>} right={<span className="small mute">Alberta 511</span>} />
    </Card>
  );
}

function Row({ left, right, onClick }: { left: ReactNode; right: ReactNode; onClick?: () => void }) {
  return <div className={`hrow ${onClick ? 'click' : ''}`} onClick={onClick}><div style={{ minWidth: 0 }}>{left}</div><div style={{ textAlign: 'right', flex: 'none' }}>{right}</div></div>;
}
