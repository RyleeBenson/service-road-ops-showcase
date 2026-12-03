import { useState } from 'react';
import { api } from '../api';
import { useSession } from '../ui';

const DEMO_HOST = location.hostname.startsWith('demo.') || location.hostname === 'localhost';

export default function SignIn() {
  const { setUser } = useSession();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [f, setF] = useState({ email: '', name: '', company: '', phone: '', code: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function sendCode(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { await api('/api/auth/code', { method: 'POST', json: { email: f.email } }); setStep('code'); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { const d = await api('/api/auth/verify', { method: 'POST', json: f }); setUser(d.user); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="auth">
      <section className="auth-art">
        <svg className="lines" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice"><g stroke="#e8a33a" strokeWidth="1" fill="none">{Array.from({ length: 26 }, (_, i) => <path key={i} d={`M${-50 + i * 30} 800 C ${150 + i * 12} ${500 - i * 6}, ${260 + i * 8} ${300}, ${330 + i * 4} -20`} />)}</g></svg>
        <div className="row" style={{ gap: 10, position: 'relative' }}><img src="/logo.svg" width="34" height="34" style={{ borderRadius: 8 }} alt="" /><b>Service Road Ops</b></div>
        <div style={{ position: 'relative' }}>
          <div className="eyebrow" style={{ color: '#e8a33a' }}>For oilfield service companies</div>
          <h1 style={{ marginTop: 10 }}>One app runs the whole operation.</h1>
          <ul>
            <li><span><b>The day, in one place.</b> Board, crews, trucks, field tickets, safety and timesheets.</span></li>
            <li><span><b>Billed right.</b> Tickets signed on site and checked against the customer's rates.</span></li>
            <li><span><b>Know your numbers.</b> Profit by truck, job and customer, with the reason.</span></li>
            <li><span><b>Answers with receipts.</b> The AI drafts; a person confirms money, crews and customers.</span></li>
          </ul>
        </div>
        <div className="tiny" style={{ color: '#8f8775', position: 'relative' }}>Built by Service Road in Northern Alberta · stored in Canada</div>
      </section>
      <section className="auth-form">
        <div className="box">
          {step === 'email' ? (
            <form className="stack" onSubmit={sendCode} style={{ gap: 14 }}>
              <div><h1 style={{ fontSize: 26 }}>Get started</h1><p className="mute" style={{ margin: '6px 0 0' }}>No password. We email you a 6-digit code.</p></div>
              <div className="field"><label htmlFor="email">Work email</label><input id="email" className="input" type="email" autoComplete="email" inputMode="email" required value={f.email} onChange={set('email')} autoFocus /></div>
              <div className="field"><label htmlFor="name">Your name</label><input id="name" className="input" autoComplete="name" value={f.name} onChange={set('name')} /></div>
              <div className="grid g2" style={{ gap: 10 }}>
                <div className="field"><label htmlFor="company">Company</label><input id="company" className="input" autoComplete="organization" value={f.company} onChange={set('company')} /></div>
                <div className="field"><label htmlFor="phone">Mobile (optional)</label><input id="phone" className="input" type="tel" autoComplete="tel" value={f.phone} onChange={set('phone')} /></div>
              </div>
              {error && <div className="err">{error}</div>}
              <button className="btn block" disabled={busy}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Sending</> : 'Email me a code'}</button>
              <p className="tiny faint" style={{ margin: 0 }}>Already have an account? Just enter your email; the other fields are ignored.</p>
              {DEMO_HOST && <a className="btn ghost block" href="/try">Just looking? Try the demo, no sign-up</a>}
              <a className="btn ghost block" href="/explore">Look up Alberta facilities and LSDs</a>
            </form>
          ) : (
            <form className="stack" onSubmit={verify} style={{ gap: 14 }}>
              <div><h1 style={{ fontSize: 26 }}>Check your email</h1><p className="mute" style={{ margin: '6px 0 0' }}>We sent a code to <b>{f.email}</b>. It's good for 10 minutes.</p></div>
              <input className="input code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" required value={f.code} onChange={e => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} autoFocus aria-label="6-digit code" />
              {error && <div className="err">{error}</div>}
              <button className="btn block" disabled={busy || f.code.length !== 6}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Checking</> : 'Sign in'}</button>
              <button type="button" className="btn ghost block" onClick={() => { setStep('email'); setF({ ...f, code: '' }); }}>Use a different email</button>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
