import { Link, Icon } from '../ui';
import { useMeta } from '../ops';
import { useAccess, ModeSwitch, MARKET_PATHS, TEAM_ROLES } from '../mode';

// Phone: everything that doesn't fit in the five tabs.
export default function More() {
  const { meta } = useMeta();
  const acc = useAccess();
  const items = [
    { to: '/dash', label: 'Dashboard', d: acc?.mode === 'team' ? 'Every truck and every person, the way you set it up' : 'Facilities, activity, headlines and write-ups', icon: Icon.board },
    { to: '/home', label: 'Home', d: 'The business on one page, with your brief', icon: Icon.today, perm: 'home' },
    { to: '/finance', label: 'Finance', d: 'Revenue, profit by truck and job, who owes us, the next 90 days', icon: Icon.reports, perm: 'finance' },
    { to: '/scheduled', label: 'Scheduled reports', d: 'Daily, weekly and customer reports written by AI, sent on schedule', icon: Icon.send, perm: 'reports' },
    { to: '/tasks', label: 'Follow-ups', d: 'Calls and emails to return, quotes to send; reminders on your phone', icon: Icon.clock, perm: 'tasks' },
    { to: '/quotes', label: 'Quotes', d: 'Price work from the price book; customer accepts from a link; one click to the job', icon: Icon.invoice, perm: 'quotes' },
    { to: '/capture', label: 'Capture', d: 'Photograph tickets, invoices, the whiteboard, or paste a customer text', icon: Icon.camera },
    { to: '/calendar', label: 'Calendar', d: 'Jobs, shop days, time off and expiries; add to your phone', icon: Icon.today },
    { to: '/team', label: 'Team', d: 'Channels and threads for dispatch, shop, safety, office', icon: Icon.chat },
    // Approvers get Timesheets; anyone else only sees My time when their sign-in is linked to an employee record.
    ...(meta?.permissions.includes('time.approve') ? [{ to: '/timesheets', label: 'Timesheets', d: 'Approve hours, overtime and LOA; export to payroll', icon: Icon.clock }]
      : meta?.personId ? [{ to: '/time', label: 'My time', d: 'Your hours this pay period', icon: Icon.clock }] : []),
    { to: '/safety', label: 'Safety', d: 'Hazard assessments, journeys and check-ins, near misses and incidents', icon: Icon.shield },
    { to: '/records', label: 'Records', d: 'Documents, notes and photos of paperwork, searchable', icon: Icon.reports },
    { to: '/facilities', label: 'Facilities', d: 'Every Alberta facility on a map, site-visit routes', icon: Icon.map, perm: 'sites' },
    { to: '/roads', label: 'Roads and LSDs', d: 'LSD finder and road reports on today’s routes', icon: Icon.road },
    { to: '/tickets', label: 'Field tickets', d: 'Review, approve and fix tickets from the field', icon: Icon.ticket, perm: 'tickets.approve' },
    { to: '/invoices', label: 'Invoices', d: 'Approved tickets into invoices, export to accounting', icon: Icon.invoice, perm: 'billing' },
    { to: '/prices', label: 'Price book', d: 'Standard and customer rates', icon: Icon.jobs, perm: 'billing' },
    { to: '/inbox', label: 'Inbox', d: 'Company email sorted by the AI', icon: Icon.send, perm: 'inbox' },
    { to: '/spend', label: 'Spend', d: 'Fuel and card charges by person, truck and job', icon: Icon.ops, perm: 'spend' },
    { to: '/connections', label: 'Connections', d: 'Email, fuel cards, accounting, GPS, FieldCap', icon: Icon.plug, perm: 'connect' },
    { to: '/people', label: 'People', d: 'Crew, licences, tickets, time off', icon: Icon.people },
    { to: '/customers', label: 'Customers', d: 'Operators, sites, contacts and their timelines', icon: Icon.building },
    { to: '/sheets', label: 'Crew sheets', d: "Each person's day: jobs, sites, crew, directions", icon: Icon.reports },
    { to: '/import', label: 'Import', d: 'Fleet and crew lists from CSV or Google Sheets', icon: Icon.upload, perm: 'import' },
    { to: '/sales/pipeline', label: 'Sales pipeline', d: 'Who to call, deals, weekly report', icon: Icon.jobs, perm: 'crm' },
    { to: '/sales', label: 'Market activity', d: 'New AER licences and spuds this week', icon: Icon.today },
    { to: '/map', label: 'Map', d: 'Facilities, licences and rigs', icon: Icon.map },
    { to: '/operators', label: 'Operators', d: 'Who is drilling, ranked', icon: Icon.ops },
    { to: '/dispatch', label: 'Ask AI', d: 'Evidence-cited plans and sales reports', icon: Icon.ask },
    { to: '/reports', label: 'AI reports', d: 'Everything the AI has written for you', icon: Icon.reports },
    { to: '/settings', label: 'Settings', d: 'Notifications, team and roles, connections', icon: Icon.settings },
  ];
  return (
    <>
      <div className="head"><div><h1>More</h1></div></div>
      {TEAM_ROLES.includes(meta?.role ?? '') && !meta?.viewing && <ModeSwitch acc={acc} />}
      <div className="sheet">{items.filter((i: any) => (!i.perm || meta?.permissions.includes(i.perm)) && !(acc?.mode === 'team' && MARKET_PATHS.test(i.to))).map(i => <Link key={i.to} to={i.to} className="navlink more-link">{i.icon}<div><div style={{ fontWeight: 600, color: 'var(--ink)' }}>{i.label}</div><div className="tiny mute">{i.d}</div></div></Link>)}</div>
    </>
  );
}
