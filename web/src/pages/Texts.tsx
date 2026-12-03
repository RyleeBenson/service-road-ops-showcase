// Text messages: whether texting is connected, a test text, and every text sent and received for this company.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { toast, Skeleton, Link } from '../ui';
import { useMeta, can } from '../ops';

const ST: Record<string, [string, string]> = {
  logged: ['Logged, not sent', 'amber'], queued: ['Queued', ''], sent: ['Sent', 'blue'], delivered: ['Delivered', 'green'],
  undelivered: ['Not delivered', 'red'], failed: ['Failed', 'red'], blocked: ['Opted out', 'red'], received: ['Reply', 'green'],
};

export default function Texts() {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null);
  const [phone, setPhone] = useState(''); const [busy, setBusy] = useState(false);
  const [sim, setSim] = useState({ phone: '', body: '' });
  const load = () => api('/api/ops/sms').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  if (!meta) return null;
  if (!can(meta, 'sms')) return <div className="empty">Texts are managed by the owner, dispatch and office.</div>;
  if (!d) return <Skeleton rows={8} />;
  const owner = can(meta, 'admin');
  async function test() {
    setBusy(true);
    try { const r = await api('/api/ops/sms/test', { method: 'POST', json: { phone } }); toast(r.status === 'logged' ? 'Logged. It will send once texting is connected.' : r.error ? r.error : 'Sent. Check your phone.'); load(); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function simulate() {
    try { const r = await api('/api/ops/sms/simulate-reply', { method: 'POST', json: sim }); toast(r.reply ? `Auto-reply: ${r.reply}` : 'Handled.'); setSim({ ...sim, body: '' }); load(); }
    catch (e: any) { toast(e.message); }
  }
  return (
    <>
      <div className="head">
        <div><h1>Text messages</h1><p>Texts to crews and customers from one Service Road number. Replies come back to the job and to dispatch. Anyone who replies STOP gets no more texts until they reply START.</p></div>
        <div className="row"><Link to="/settings" className="btn ghost sm">Settings</Link></div>
      </div>
      <div className="sheet" style={{ marginBottom: 14 }}>
        <div className="sheet-h"><h2>Connection</h2><span className={`pill ${d.configured ? 'green' : 'amber'}`}>{d.configured ? `Connected · ${d.from}` : 'Not connected'}</span></div>
        <div className="sheet-b stack">
          {!d.configured && <div className="cf warn"><i>!</i>Texts are logged here but not sent until a number is connected (Azure toll-free or an Android phone). Everything else works, so you can try it now.</div>}
          {owner && <div className="row" style={{ flexWrap: 'wrap' }}>
            <input className="input" style={{ maxWidth: 220 }} inputMode="tel" placeholder="Your mobile number" value={phone} onChange={e => setPhone(e.target.value)} />
            <button className="btn" disabled={busy || !phone.trim()} onClick={test}>{busy ? 'Sending…' : 'Send a test text'}</button>
          </div>}
          {owner && !d.configured && <details><summary className="small">Try a reply without a phone</summary>
            <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
              <input className="input sm" style={{ maxWidth: 180 }} placeholder="From number" value={sim.phone} onChange={e => setSim({ ...sim, phone: e.target.value })} />
              <input className="input sm" style={{ flex: 1, minWidth: 160 }} placeholder="Reply text, or STOP" value={sim.body} onChange={e => setSim({ ...sim, body: e.target.value })} />
              <button className="btn ghost sm" disabled={!sim.phone || !sim.body} onClick={simulate}>Receive</button>
            </div></details>}
        </div>
      </div>
      <div className="sheet scroll-x">
        <div className="sheet-h"><h2>Recent texts</h2><span className="tiny mute">{d.messages.length}</span></div>
        {d.messages.length === 0 ? <div className="empty small">No texts yet.</div> : (
          <table className="log cards">
            <thead><tr><th>When</th><th>Who</th><th>Message</th><th>Status</th></tr></thead>
            <tbody>{d.messages.map((m: any) => (
              <tr key={m.id}>
                <td className="small nowrap">{new Date(m.created_at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                <td><b>{m.who || m.phone}</b><div className="tiny mute mono">{m.direction === 'in' ? 'from ' : 'to '}{m.phone}</div></td>
                <td className="small" style={{ whiteSpace: 'pre-wrap', maxWidth: 420 }}>{m.body}{m.context?.job_id && <div className="tiny"><Link to={`/jobs/${m.context.job_id}`}>Open the job</Link></div>}{m.error && <div className="tiny" style={{ color: 'var(--red)' }}>{m.error}</div>}</td>
                <td><span className={`pill ${ST[m.status]?.[1] ?? ''}`}>{ST[m.status]?.[0] ?? m.status}</span>{m.actor && <div className="tiny mute">{m.actor}</div>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}
