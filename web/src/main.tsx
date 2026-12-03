import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles.css';
import { api, getViewAs, setViewAs, type User } from './api';
import { Router, SessionCtx, useRoute, useSession, Link, Icon, Toaster } from './ui';
import { MetaCtx, type Meta } from './ops';
import SignIn from './pages/SignIn';
import TryDemo from './pages/TryDemo';
import Today from './pages/Today';
import MapPage from './pages/MapPage';
import Operators, { OperatorDetail } from './pages/Operators';
import Dispatch from './pages/Dispatch';
import ReportPage, { Reports } from './pages/Report';
import Settings from './pages/Settings';
import Texts from './pages/Texts';
import Board from './pages/Board';
import Fleet, { UnitPage } from './pages/Fleet';
import Jobs, { JobPage } from './pages/Jobs';
import People, { PersonPage } from './pages/People';
import Customers, { CustomerPage } from './pages/Customers';
import Import from './pages/Import';
import Sheets from './pages/Sheets';
import More from './pages/More';
import Portal from './pages/Portal';
import Crm from './pages/Crm';
import Home from './pages/Home';
import { Connections, Inbox, Spend } from './pages/Connect';
import { AskPanel, openAsk } from './ask';
import { PeekLayer } from './peek';
import { ViewAsPicker } from './pages/OpsSettings';
import Capture, { Costs } from './pages/Capture';
import Records from './pages/Records';
import Sites from './pages/Sites';
import Calendar from './pages/Calendar';
import Team from './pages/Team';
import Roads from './pages/Roads';
import Safety, { NewFlha, NewReport, SafetyPage } from './pages/Safety';
import Timesheets, { MyTime, DayEditor } from './pages/Timesheets';
import Finance from './pages/Finance';
import ScheduledReports from './pages/Reports';
import Tasks from './pages/Accounts';
import Quotes, { QuotePage, QuoteAccept } from './pages/Quotes';
import Stock, { TagPage } from './pages/Field';
import Explore from './pages/Explore';
import { useAccess, ModeSwitch, TeamModeNotice, MARKET_PATHS } from './mode';
import Dashboards from './pages/Dashboards';
import Tickets, { TicketPage, Invoices, InvoicePage, PriceBook, ApprovePage } from './pages/Tickets';
import SetUpCompany, { type NoCompany } from './pages/SetUpCompany';

const OPS = [
  { to: '/home', label: 'Home', icon: Icon.today },
  { to: '/board', label: 'Board', icon: Icon.board },
  { to: '/jobs', label: 'Jobs', icon: Icon.jobs },
  { to: '/fleet', label: 'Fleet', icon: Icon.truck },
  { to: '/people', label: 'People', icon: Icon.people },
  { to: '/customers', label: 'Customers', icon: Icon.building },
];
const MARKET = [
  { to: '/sales/pipeline', label: 'Pipeline', icon: Icon.jobs },
  { to: '/sales', label: 'Market activity', icon: Icon.today },
  { to: '/map', label: 'Map', icon: Icon.map },
  { to: '/operators', label: 'Operators', icon: Icon.ops },
  { to: '/dispatch', label: 'Ask AI', icon: Icon.ask },
  { to: '/reports', label: 'AI reports', icon: Icon.reports },
];

function Shell() {
  const { path } = useRoute();
  const { user } = useSession();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [metaErr, setMetaErr] = useState('');
  const [noCompany, setNoCompany] = useState<NoCompany | null>(null);
  const loadMeta = () => api<Meta>('/api/ops/meta').then(m => { setMeta(m); setMetaErr(''); }).catch(e => { if (e.data?.public) { location.href = '/explore'; return; } if (e.data?.noCompany) setNoCompany(e.data); setMetaErr(e.message); });
  // Market or Team mode (docs/TIERS-PLAN.md). The server enforces it; the shell only hides what would be refused.
  const acc = useAccess();
  useEffect(() => { loadMeta(); }, []);
  const teamMode = acc?.mode === 'team';
  const TITLES: [RegExp, string][] = [[/^\/home/, 'Home'], [/^\/dash/, 'Dashboard'], [/^\/finance/, 'Finance'], [/^\/scheduled/, 'Scheduled reports'], [/^\/tasks/, 'Follow-ups'], [/^\/quotes/, 'Quotes'], [/^\/board/, 'Board'], [/^\/jobs/, 'Jobs'], [/^\/fleet/, 'Fleet'], [/^\/people/, 'People'], [/^\/customers/, 'Customers'], [/^\/sheets/, meta?.role === 'field' ? 'My day' : 'Crew sheets'], [/^\/capture/, 'Capture'], [/^\/records/, 'Records'], [/^\/facilities/, 'Facilities'], [/^\/costs/, 'Supplier costs'], [/^\/calendar/, 'Calendar'], [/^\/team/, 'Team'], [/^\/roads/, 'Roads and LSDs'], [/^\/stock|^\/t\//, 'Equipment and stock'], [/^\/safety/, 'Safety'], [/^\/timesheets/, 'Timesheets'], [/^\/time/, 'My time'], [/^\/tickets/, meta?.role === 'field' ? 'My tickets' : 'Field tickets'], [/^\/invoices/, 'Invoices'], [/^\/prices/, 'Price book'], [/^\/inbox/, 'Inbox'], [/^\/spend/, 'Spend'], [/^\/connections/, 'Connections'], [/^\/sales\/pipeline/, 'Pipeline'], [/^\/sales/, 'Market activity'], [/^\/map/, 'Map'], [/^\/operators/, 'Operators'], [/^\/dispatch|^\/ask/, 'Ask AI'], [/^\/reports|^\/r\//, 'AI reports'], [/^\/import/, 'Import'], [/^\/settings/, 'Settings'], [/^\/portal/, 'Your work'], [/^\/more/, 'More']];
  const pageTitle = TITLES.find(([re]) => re.test(path === '/' ? (meta?.role === 'customer' ? '/portal' : meta?.role === 'field' ? '/sheets' : meta?.role === 'sales' ? '/sales/pipeline' : meta?.role === 'dispatcher' ? '/board' : '/home') : path))?.[1];
  useEffect(() => { document.title = noCompany && !meta ? 'Set up your company · Service Road Ops' : pageTitle ? `${pageTitle} · Service Road Ops` : 'Service Road Ops'; }, [pageTitle, noCompany, meta]);
  const role = meta?.role ?? '';
  const home = role === 'customer' ? '/portal' : role === 'sales' ? '/sales/pipeline' : role === 'field' ? '/sheets' : role === 'dispatcher' ? '/board' : '/home';
  const viewing = getViewAs();
  // Wait for the role before drawing the menu, so a customer's portal never starts the staff screens' requests.
  if (!meta && !metaErr) return null;
  if (noCompany && !meta && !viewing) return <SetUpCompany info={noCompany} />;
  if (metaErr && !meta) return (
    <div className="auth-form" style={{ minHeight: '100%' }}><div className="box stack" style={{ textAlign: 'center' }}>
      <img src="/logo.svg" alt="" style={{ width: 48, height: 48, borderRadius: 10, margin: '0 auto' }} />
      <h1 style={{ fontSize: 24 }}>{viewing ? 'Pick who to view as' : 'Almost there'}</h1><p className="mute">{metaErr}</p>
      {viewing ? <button className="btn" onClick={() => setViewAs(null)}>Back to my own view</button> : <button className="btn ghost" onClick={async () => { await api('/api/auth/signout', { method: 'POST' }); location.href = '/'; }}>Sign out</button>}
    </div></div>
  );
  if (role === 'customer') return (
    <MetaCtx.Provider value={{ meta, reload: loadMeta }}>
      {meta?.viewing && <ViewingBar meta={meta} />}
      {!meta?.viewing && user?.is_test && !meta?.settings.presentation ? <div className="viewbar test">Test account · customer: real access rules.</div> : null}
      {user?.id.startsWith('guest-') ? <div className="viewbar guest">Live demo of a made-up company, read-only. <a href="/try">Switch role</a> <a href="https://serviceroad.ca/#contact">Book a walkthrough</a></div> : null}
      <div className="app" style={{ gridTemplateColumns: '1fr' }}>
        <main className="main" style={{ margin: '0 auto', paddingBottom: 40 }}>
          <div className="row" style={{ marginBottom: 18 }}><img src="/logo.svg" alt="" style={{ width: 28, height: 28, borderRadius: 6 }} /><b>{meta?.company.name}</b><span className="sp" />{!meta?.viewing && <button className="btn ghost sm" onClick={async () => { await api('/api/auth/signout', { method: 'POST' }); location.href = '/'; }}>Sign out</button>}</div>
          <Portal />
        </main>
        <AskPanel />
        <PeekLayer />
        <Toaster />
      </div>
    </MetaCtx.Provider>
  );
  const p = path === '/' ? home : path;
  const active = (to: string) => p === to || (to !== '/sales' && p.startsWith(to + '/'));
  let page;
  if (!meta) page = null;
  else if (teamMode && MARKET_PATHS.test(p)) page = <TeamModeNotice locked={!!acc?.locked} />;
  else if (p === '/dash') page = <Dashboards />;
  else if (p === '/ask') page = <AskPage />;
  else if (p === '/home') page = <Home />;
  else if (p === '/finance' || p === '/finance/profit' || p === '/finance/fieldcap') page = <Finance key={p} tab={p === '/finance' ? undefined : p.slice(9)} />;
  else if (p === '/scheduled') page = <ScheduledReports />;
  else if (p === '/tasks') page = <Tasks />;
  else if (p === '/quotes') page = <Quotes />;
  else if (p.startsWith('/quotes/')) page = <QuotePage key={p} id={decodeURIComponent(p.slice(8))} />;
  else if (p === '/connections') page = <Connections />;
  else if (p === '/inbox') page = <Inbox />;
  else if (p === '/spend') page = <Spend />;
  else if (p === '/board') page = <Board />;
  else if (p === '/fleet') page = <Fleet />;
  else if (p.startsWith('/fleet/')) page = <UnitPage id={decodeURIComponent(p.slice(7))} />;
  else if (p === '/jobs') page = <Jobs />;
  else if (p.startsWith('/jobs/')) page = <JobPage id={decodeURIComponent(p.slice(6))} />;
  else if (p === '/people') page = <People />;
  else if (p.startsWith('/people/')) page = <PersonPage id={decodeURIComponent(p.slice(8))} />;
  else if (p === '/customers') page = <Customers />;
  else if (p.startsWith('/customers/')) page = <CustomerPage id={decodeURIComponent(p.slice(11))} />;
  else if (p === '/import') page = <Import />;
  else if (p === '/sheets' || p.startsWith('/sheets/')) page = <Sheets date={p.slice(8) || undefined} />;
  else if (p === '/capture') page = <Capture />;
  else if (p === '/records') page = <Records />;
  else if (p === '/facilities') page = <Sites />;
  else if (p === '/costs') page = <Costs />;
  else if (p === '/calendar') page = <Calendar />;
  else if (p === '/team' || p.startsWith('/team/')) page = <Team channel={p.slice(6) || undefined} />;
  else if (p === '/roads') page = <Roads />;
  else if (p === '/stock') page = <Stock />;
  else if (p.startsWith('/t/')) page = <TagPage key={p} code={decodeURIComponent(p.slice(3))} />;
  else if (p === '/timesheets') page = meta.permissions.includes('time.approve') ? <Timesheets /> : <MyTime />;
  else if (p === '/time') page = <MyTime />;
  else if (/^\/time\/\d{4}-\d{2}-\d{2}$/.test(p)) page = <DayEditor key={p} date={p.slice(6)} />;
  else if (p === '/safety') page = <Safety />;
  else if (/^\/safety\/(journeys|flha|tailgate|reports|actions)$/.test(p)) page = <Safety key={p} tab={p.slice(8)} />;
  else if (p.startsWith('/safety/new/flha/')) page = <NewFlha key={p} bookingId={decodeURIComponent(p.slice(17))} />;
  else if (/^\/safety\/new\/(near_miss|incident|tailgate)$/.test(p)) page = <NewReport key={p} kind={p.slice(12)} />;
  else if (p.startsWith('/safety/')) page = <SafetyPage key={p} id={decodeURIComponent(p.slice(8))} />;
  else if (p === '/tickets') page = <Tickets />;
  else if (p.startsWith('/tickets/new/')) page = <TicketPage key={p} offlineBooking={decodeURIComponent(p.slice(13))} />;
  else if (p.startsWith('/tickets/')) page = <TicketPage key={p} id={decodeURIComponent(p.slice(9))} />;
  else if (p === '/invoices') page = <Invoices />;
  else if (p.startsWith('/invoices/')) page = <InvoicePage id={decodeURIComponent(p.slice(10))} />;
  else if (p === '/prices') page = <PriceBook />;
  else if (p === '/more') page = <More />;
  else if (p === '/sales/pipeline') page = <Crm />;
  else if (p === '/sales') page = <Today />;
  else if (p === '/map') page = <MapPage />;
  else if (p === '/operators') page = <Operators />;
  else if (p.startsWith('/operators/')) page = <OperatorDetail name={decodeURIComponent(p.slice(11))} />;
  else if (p === '/dispatch') page = <Dispatch />;
  else if (p === '/reports') page = <Reports />;
  else if (p.startsWith('/r/')) page = <ReportPage id={p.slice(3)} />;
  else if (p === '/settings') page = <Settings />;
  else if (p === '/settings/sms') page = <Texts />;
  else page = <div className="empty"><h1>Not found</h1><p><Link to="/">Back to the start</Link></p></div>;
  const wide = p === '/dash' || p.startsWith('/finance') || p === '/board' || p === '/fleet' || p === '/home' || p === '/calendar' || p.startsWith('/team');
  const tabs = role === 'field'
    ? [{ to: '/sheets', label: 'My day', icon: Icon.today }, { to: '/tickets', label: 'Tickets', icon: Icon.ticket }, { to: '/time', label: 'Time', icon: Icon.clock }, { to: '/team', label: 'Team', icon: Icon.chat }, { to: '/settings', label: 'Me', icon: Icon.settings }]
    : role === 'sales' ? [{ to: '/sales/pipeline', label: 'Pipeline', icon: Icon.jobs }, OPS[5], { to: '/tasks', label: 'Follow-ups', icon: Icon.clock }, teamMode ? { to: '/dash', label: 'Dashboard', icon: Icon.board } : { to: '/sales', label: 'Market', icon: Icon.today }, { to: '/more', label: 'More', icon: Icon.more }]
    : role === 'dispatcher' ? [OPS[1], OPS[2], OPS[3], OPS[4], { to: '/more', label: 'More', icon: Icon.more }]
    : [OPS[0], OPS[1], OPS[2], OPS[3], { to: '/more', label: 'More', icon: Icon.more }];
  const moreActive = !tabs.slice(0, 4).some(t => active(t.to));
  return (
    <MetaCtx.Provider value={{ meta, reload: loadMeta }}>
      <div className="app">
        {meta?.viewing && <ViewingBar meta={meta} />}
        {!meta?.viewing && user?.is_test && !meta?.settings.presentation ? <div className="viewbar test">Test account · {meta?.role}: real access rules. <button onClick={async () => { await api('/api/auth/signout', { method: 'POST' }); location.href = '/'; }}>Sign out</button></div> : null}
        {user?.id.startsWith('guest-') ? <div className="viewbar guest">Live demo of a made-up company, read-only. <a href="/try">Switch role</a> <a href="https://serviceroad.ca/#contact">Book a walkthrough</a></div> : null}
        <aside className="side">
          <div className="brand"><img src="/logo.svg" alt="" /><div><b>Service Road Ops</b><span>{meta?.company.name ?? ''}{role ? ` · ${role}` : ''}</span></div></div>
          {['owner', 'dispatcher', 'office', 'sales'].includes(role) && !meta?.viewing && <ModeSwitch acc={acc} />}
          <Link to="/dash" className={`navlink ${active('/dash') ? 'on' : ''}`}>{Icon.board}Dashboard</Link>
          {role === 'field' && <Link to="/sheets" className={`navlink ${active('/sheets') ? 'on' : ''}`}>{Icon.today}My day</Link>}
          {role === 'field' && <Link to="/tickets" className={`navlink ${active('/tickets') ? 'on' : ''}`}>{Icon.ticket}My tickets</Link>}
          {role === 'field' && <Link to="/time" className={`navlink ${active('/time') ? 'on' : ''}`}>{Icon.clock}My time</Link>}
          {OPS.filter(n => role !== 'field' ? (n.to !== '/home' || ['owner', 'office', 'dispatcher'].includes(role)) : ['/board', '/fleet'].includes(n.to)).map(n => <Link key={n.to} to={n.to} className={`navlink ${active(n.to) ? 'on' : ''}`}>{n.icon}{n.label}</Link>)}
          <div className="sidebar-h">Workspace</div>
          {role !== 'sales' && <Link to="/capture" className={`navlink ${active('/capture') ? 'on' : ''}`}>{Icon.camera}Capture</Link>}
          <Link to="/records" className={`navlink ${active('/records') ? 'on' : ''}`}>{Icon.reports}Records</Link>
          <Link to="/calendar" className={`navlink ${active('/calendar') ? 'on' : ''}`}>{Icon.today}Calendar</Link>
          <Link to="/team" className={`navlink ${active('/team') ? 'on' : ''}`}>{Icon.chat}Team<Unread /></Link>
          <Link to="/safety" className={`navlink ${active('/safety') ? 'on' : ''}`}>{Icon.shield}Safety</Link>
          <Link to="/roads" className={`navlink ${active('/roads') ? 'on' : ''}`}>{Icon.road}Roads and LSDs</Link>
          {role !== 'sales' && <Link to="/stock" className={`navlink ${active('/stock') || p.startsWith('/t/') ? 'on' : ''}`}>{Icon.truck}Equipment and stock</Link>}
          {role !== 'field' && <><div className="sidebar-h">Office</div>
          {meta?.permissions.includes('finance') && <Link to="/finance" className={`navlink ${active('/finance') ? 'on' : ''}`}>{Icon.reports}Finance</Link>}
          {meta?.permissions.includes('reports') && <Link to="/scheduled" className={`navlink ${active('/scheduled') ? 'on' : ''}`}>{Icon.send}Scheduled reports</Link>}
          {meta?.permissions.includes('inbox') && <Link to="/inbox" className={`navlink ${active('/inbox') ? 'on' : ''}`}>{Icon.send}Inbox</Link>}
          {meta?.permissions.includes('spend') && <Link to="/spend" className={`navlink ${active('/spend') ? 'on' : ''}`}>{Icon.ops}Spend</Link>}
          <Link to="/sheets" className={`navlink ${active('/sheets') ? 'on' : ''}`}>{Icon.reports}Crew sheets</Link>
          {meta?.permissions.includes('time.approve') && <Link to="/timesheets" className={`navlink ${active('/timesheets') ? 'on' : ''}`}>{Icon.clock}Timesheets</Link>}
          {meta?.permissions.includes('tickets.approve') && <Link to="/tickets" className={`navlink ${active('/tickets') ? 'on' : ''}`}>{Icon.ticket}Field tickets</Link>}
          {meta?.permissions.includes('billing') && <Link to="/invoices" className={`navlink ${active('/invoices') || active('/prices') ? 'on' : ''}`}>{Icon.invoice}Invoices</Link>}</>}
          {['owner', 'dispatcher', 'sales', 'office'].includes(role) && <><div className="sidebar-h">Sales</div>
          {meta?.permissions.includes('tasks') && <Link to="/tasks" className={`navlink ${active('/tasks') ? 'on' : ''}`}>{Icon.clock}Follow-ups</Link>}
          {meta?.permissions.includes('quotes') && <Link to="/quotes" className={`navlink ${active('/quotes') ? 'on' : ''}`}>{Icon.invoice}Quotes</Link>}
          {meta?.permissions.includes('crm') && <Link to="/sales/pipeline" className={`navlink ${active('/sales/pipeline') ? 'on' : ''}`}>{Icon.jobs}Pipeline</Link>}
          {!teamMode && <Link to="/sales" className={`navlink ${active('/sales') || active('/operators') ? 'on' : ''}`}>{Icon.today}Market</Link>}
          {!teamMode && <Link to="/map" className={`navlink ${active('/map') ? 'on' : ''}`}>{Icon.map}Map</Link>}</>}
          {!teamMode && meta?.permissions.includes('sites') && <Link to="/facilities" className={`navlink ${active('/facilities') ? 'on' : ''}`}>{Icon.map}Facilities</Link>}
          <div className="grow" />
          {role === 'owner' && <ViewAsPicker />}
          {meta?.permissions.includes('connect') && <Link to="/connections" className={`navlink ${active('/connections') || active('/import') ? 'on' : ''}`}>{Icon.plug}Connections</Link>}
          <Link to="/settings" className={`navlink ${active('/settings') ? 'on' : ''}`}>{Icon.settings}Settings</Link>
          {meta?.sample && !meta.settings.presentation && <div className="side-sample"><span className="sample-flag">Sample data</span><Link to="/settings">Manage</Link></div>}
        </aside>
        <main className={`main ${wide ? 'wide' : ''}`}><InstallHint />{page}</main>
        <nav className="tabbar">
          {tabs.map((n, i) => <Link key={n.to} to={n.to} className={(i === 4 ? moreActive : active(n.to)) ? 'on' : ''}>{n.icon}{n.label}{n.to === '/team' && <Unread />}</Link>)}
        </nav>
        <AskPanel />
        <PeekLayer />
        <Toaster />
      </div>
    </MetaCtx.Provider>
  );
}

// Phones: one-time nudge to install the app on the home screen (full-screen, push notifications on iPhone).
function AskPage() {
  useEffect(() => { openAsk(); }, []);
  return <div className="empty"><h1>Ask anything</h1><p>About your day, your truck or the site.</p><button className="btn" onClick={() => openAsk()}>Ask</button></div>;
}

function Unread() {
  const [n, setN] = useState(0);
  useEffect(() => { const f = () => api('/api/ops/space/unread').then(x => setN(x.unread)).catch(() => {}); f(); const iv = setInterval(f, 30000); return () => clearInterval(iv); }, []);
  return n ? <span className="nav-badge">{n > 99 ? '99+' : n}</span> : null;
}

function InstallHint() {
  const [hide, setHide] = useState(() => localStorage.getItem('installHint') === 'no');
  const phone = matchMedia('(max-width: 860px)').matches;
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;
  if (hide || !phone || standalone) return null;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  return <div className="banner install"><span>{ios ? <>Install: tap <b>Share</b> → <b>Add to Home Screen</b></> : <>Install: browser menu → <b>Add to Home screen</b></>}</span><span className="sp" /><button className="btn ghost sm" onClick={() => { localStorage.setItem('installHint', 'no'); setHide(true); }}>Got it</button></div>;
}

function ViewingBar({ meta }: { meta: Meta }) {
  const v = getViewAs();
  return <div className="viewbar">Viewing as <b>{v?.label ?? meta.viewing}</b>: exactly what they can see and do. <button onClick={() => setViewAs(null)}>Back to owner view</button></div>;
}

const isExplore = () => location.pathname === '/explore' || location.pathname.startsWith('/explore/') || location.pathname === '/pricing';

function Root() {
  const [state, setState] = useState<{ user: User | null; vapid: string; ready: boolean }>({ user: null, vapid: '', ready: false });
  useEffect(() => {
    if (location.pathname.startsWith('/approve/') || location.pathname.startsWith('/q/') || location.pathname === '/try' || isExplore()) { setState(s => ({ ...s, ready: true })); return; }
    api<{ user: User; vapidPublicKey: string }>('/api/me').then(d => {
      // Free and Individual accounts have no company workspace: they live in the facility explorer.
      if (d.user?.kind === 'public') { location.replace('/explore'); return; }
      setState({ user: d.user, vapid: d.vapidPublicKey, ready: true });
    }).catch(() => setState(s => ({ ...s, ready: true })));
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);
  const setUser = (u: User | null) => { setState(s => ({ ...s, user: u })); if (u) api('/api/me').then(d => setState(s => ({ ...s, vapid: d.vapidPublicKey }))); };
  if (location.pathname.startsWith('/q/')) return <Router><QuoteAccept token={decodeURIComponent(location.pathname.slice(3))} /><Toaster /></Router>;
  if (location.pathname.startsWith('/approve/')) return <Router><ApprovePage token={decodeURIComponent(location.pathname.slice(9))} /><Toaster /></Router>;
  if (location.pathname === '/try') return <Router><TryDemo /></Router>;
  if (isExplore()) return <Router><Explore /></Router>;
  if (!state.ready) return null;
  return (
    <SessionCtx.Provider value={{ user: state.user, vapid: state.vapid, setUser }}>
      <Router>{state.user ? <Shell /> : <SignIn />}</Router>
    </SessionCtx.Provider>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);
