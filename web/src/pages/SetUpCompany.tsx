// Signed in, but not part of a company yet: ask Service Road for a company workspace, or wait for an owner to add you.
// Service Road approves each request by hand (worker/src/signup.ts).
import { useState } from 'react';
import { api } from '../api';

const TIMEZONES: [string, string][] = [
  ['America/Edmonton', 'Mountain (Alberta)'], ['America/Vancouver', 'Pacific (BC)'], ['America/Regina', 'Saskatchewan'],
  ['America/Winnipeg', 'Central (Manitoba)'], ['America/Toronto', 'Eastern (Ontario, Quebec)'], ['America/Halifax', 'Atlantic'],
  ['America/St_Johns', 'Newfoundland'], ['America/Whitehorse', 'Yukon'], ['America/Yellowknife', 'Northwest Territories'],
];

export interface NoCompany { email: string; name: string; company: string; request: { id: string; company: string; status: 'open' | 'granted' | 'declined'; created_at: string } | null }

export default function SetUpCompany({ info }: { info: NoCompany }) {
  const [req, setReq] = useState(info.request);
  const [f, setF] = useState({ company: info.request?.company || info.company || '', timezone: 'America/Edmonton', phone: '', message: '' });
  const [editing, setEditing] = useState(!info.request || info.request.status !== 'open');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const signOut = async () => { await api('/api/auth/signout', { method: 'POST' }); location.href = '/'; };

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { const r = await api('/api/signup/request', { method: 'POST', json: f }); setReq(r.request); setEditing(false); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="auth-form" style={{ minHeight: '100%' }}>
      <div className="box stack" style={{ gap: 14 }}>
        <img src="/logo.svg" alt="" style={{ width: 40, height: 40, borderRadius: 9 }} />
        {req?.status === 'open' && !editing ? (
          <>
            <div><h1 style={{ fontSize: 26 }}>Thanks. We're setting up {req.company}.</h1>
              <p className="mute" style={{ margin: '6px 0 0' }}>Service Road checks each new company by hand. We'll email <b>{info.email}</b> when it's ready. Then sign in here and you'll be the owner.</p></div>
            <button className="btn ghost block" onClick={() => setEditing(true)}>Change the details</button>
            <a className="btn ghost block" href="/explore">Look up Alberta facilities and LSDs while you wait</a>
          </>
        ) : (
          <form className="stack" onSubmit={submit} style={{ gap: 14 }}>
            <div><h1 style={{ fontSize: 26 }}>Set up your company</h1>
              <p className="mute" style={{ margin: '6px 0 0' }}>You're signed in as <b>{info.email}</b>, but not part of a company yet.</p></div>
            {req?.status === 'declined' && <div className="err">Your last request wasn't approved. Call or text 000-000-0000 if you have questions.</div>}
            <div className="banner">If your company already uses Service Road Ops, don't make a new one. Ask your owner to add {info.email} to the team, then sign in again.</div>
            <div className="field"><label htmlFor="co">Company name</label><input id="co" className="input" required minLength={2} maxLength={80} autoComplete="organization" value={f.company} onChange={e => setF({ ...f, company: e.target.value })} /></div>
            <div className="grid g2" style={{ gap: 10 }}>
              <div className="field"><label htmlFor="tz">Time zone</label><select id="tz" className="select" value={f.timezone} onChange={e => setF({ ...f, timezone: e.target.value })}>{TIMEZONES.map(([z, l]) => <option key={z} value={z}>{l}</option>)}</select></div>
              <div className="field"><label htmlFor="ph">Mobile (optional)</label><input id="ph" className="input" type="tel" autoComplete="tel" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></div>
            </div>
            <div className="field"><label htmlFor="msg">What does your company do? (optional)</label><textarea id="msg" className="input" rows={3} maxLength={1000} value={f.message} onChange={e => setF({ ...f, message: e.target.value })} /></div>
            {error && <div className="err">{error}</div>}
            <button className="btn block" disabled={busy}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Sending</> : 'Ask for a company workspace'}</button>
            {req?.status === 'open' && <button type="button" className="btn ghost block" onClick={() => setEditing(false)}>Cancel</button>}
          </form>
        )}
        <button className="btn ghost block" onClick={signOut}>Sign out</button>
      </div>
    </div>
  );
}
