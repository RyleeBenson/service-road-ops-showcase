// demo.serviceroad.ca/try: look around the made-up Northbound Field Services with no sign-up.
// Picks a role, starts a read-only guest session (worker/src/guest.ts), then opens the app.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';

const ROLES = [
  { id: 'owner', title: 'Owner', line: 'Home, money, profit by truck, reports and Ask anything.', start: '/home' },
  { id: 'dispatcher', title: 'Dispatcher', line: 'The board, crews, trucks and today’s jobs.', start: '/board' },
  { id: 'sales', title: 'Sales', line: 'Every facility on a map, site-visit routes, the pipeline and quotes.', start: '/facilities' },
  { id: 'office', title: 'Office', line: 'Field tickets, invoices, timesheets and the inbox.', start: '/tickets' },
  { id: 'field', title: 'Crew, on a phone', line: 'My day, the clock, hazard assessments and field tickets.', start: '/sheets' },
  { id: 'customer', title: 'Customer', line: 'Their jobs, who’s coming, tickets to approve and invoices.', start: '/portal' },
] as const;

export default function TryDemo() {
  // The client's own domain doesn't host the demo (the server redirects too; this covers in-app navigation).
  if (location.hostname.startsWith('app.')) { location.replace('https://demo.serviceroad.ca/try'); return null; }
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const errRef = useRef<HTMLDivElement>(null);
  // The message sits under six role cards, below the fold on a laptop; bring it into view so the click doesn't look dead.
  useEffect(() => { if (error) errRef.current?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [error]);
  async function start(role: typeof ROLES[number]) {
    setBusy(role.id); setError('');
    try {
      localStorage.removeItem('viewAs'); localStorage.setItem('installHint', 'no');
      await api('/api/try', { method: 'POST', json: { role: role.id } });
      location.href = role.id === 'customer' ? '/' : role.start;
    } catch (e) { setError((e as Error).message); setBusy(''); }
  }
  return (
    <div className="auth try">
      <section className="auth-art">
        <svg className="lines" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice"><g stroke="#e8a33a" strokeWidth="1" fill="none">{Array.from({ length: 26 }, (_, i) => <path key={i} d={`M${-50 + i * 30} 800 C ${150 + i * 12} ${500 - i * 6}, ${260 + i * 8} ${300}, ${330 + i * 4} -20`} />)}</g></svg>
        <div className="row" style={{ gap: 10, position: 'relative' }}><img src="/logo.svg" width="34" height="34" style={{ borderRadius: 8 }} alt="" /><b>Service Road Ops</b></div>
        <div style={{ position: 'relative' }}>
          <div className="eyebrow" style={{ color: '#e8a33a' }}>Live demo · no sign-up</div>
          <h1 style={{ marginTop: 10 }}>Look around a whole oilfield service company.</h1>
          <ul>
            <li><span><b>Northbound Field Services is made up.</b> The app is real: the same one an Alberta oilfield services company runs on.</span></li>
            <li><span><b>Dates move to today</b> every night, so the board, tickets and inbox are always current.</span></li>
            <li><span><b>Read-only.</b> Open anything your role allows. Nothing you click is saved or sent.</span></li>
          </ul>
        </div>
        <div className="tiny" style={{ color: '#8f8775', position: 'relative' }}>Built by Service Road in Northern Alberta · 000-000-0000</div>
      </section>
      <section className="auth-form">
        <div className="box stack" style={{ gap: 14 }}>
          <div><h1 style={{ fontSize: 26 }}>Who do you want to be?</h1><p className="mute" style={{ margin: '6px 0 0' }}>Each role sees only what it should. Switch any time from here.</p></div>
          <div className="stack try-roles" style={{ gap: 10 }}>
            {ROLES.map(r => (
              <button key={r.id} type="button" className="try-role" disabled={!!busy} onClick={() => start(r)}>
                <b>{r.title}</b><span>{r.line}</span>
                <span className="go" aria-hidden="true">{busy === r.id ? <span className="spinner" /> : '→'}</span>
              </button>
            ))}
          </div>
          {error && <div className="err" role="alert" ref={errRef}>{error}</div>}
          <p className="tiny faint" style={{ margin: 0 }}>Want to see it on your own trucks? <a href="https://serviceroad.ca/#contact">Book a 20-minute walkthrough</a>. Already have an account? <a href="/">Sign in</a>.</p>
        </div>
      </section>
    </div>
  );
}
