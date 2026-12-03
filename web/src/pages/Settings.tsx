import { useEffect, useState } from 'react';
import { api, urlB64ToUint8, when } from '../api';
import { useSession, toast, Link } from '../ui';
import { TeamRoles, TypeRules, SampleData, CompanyRules, TestAccounts, AiAccess, AuditLog } from './OpsSettings';
import { useMeta } from '../ops';

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;

export default function Settings() {
  const { user, vapid, setUser } = useSession();
  const { meta } = useMeta();
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
  const [busy, setBusy] = useState('');
  const [conn, setConn] = useState<any>(null);
  const [csvMsg, setCsvMsg] = useState('');

  // Data-source status is for the office; other roles would only get a refusal.
  useEffect(() => { if (meta?.permissions.includes('connect')) api('/api/connectors').then(setConn).catch(() => {}); }, [meta?.role]);

  async function enablePush() {
    setBusy('push');
    try {
      const p = await Notification.requestPermission(); setPerm(p);
      if (p !== 'granted') throw new Error('Notifications were blocked. Allow them in your browser or phone settings.');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(vapid) });
      const r = await api('/api/push/subscribe', { method: 'POST', json: sub.toJSON() });
      toast(r.sent ? 'Notifications on. Check your phone.' : 'Saved. A test notification is on its way.');
    } catch (e) { toast((e as Error).message); } finally { setBusy(''); }
  }
  async function test() {
    setBusy('test');
    try { const r = await api('/api/notify/test', { method: 'POST' }); toast(`Email sent${r.pushed ? ` · ${r.pushed} device${r.pushed > 1 ? 's' : ''} notified` : ' · no phone connected yet'}`); }
    catch (e) { toast((e as Error).message); } finally { setBusy(''); }
  }
  async function ingest() {
    setBusy('ingest');
    try { const r = await api('/api/admin/ingest', { method: 'POST' }); toast(`AER refreshed: ${r.log.length} files`); api('/api/connectors').then(setConn); }
    catch (e) { toast((e as Error).message); } finally { setBusy(''); }
  }
  async function upload(file: File) {
    setCsvMsg('Importing…');
    try { const r = await api('/api/fieldcap/import', { method: 'POST', body: await file.text(), headers: { 'content-type': 'text/csv' } }); setCsvMsg(`Imported ${r.imported} tickets.`); api('/api/connectors').then(setConn); }
    catch (e) { setCsvMsg((e as Error).message); }
  }
  async function signOut() { await api('/api/auth/signout', { method: 'POST' }); setUser(null); location.href = '/'; }

  const okRuns = (conn?.runs ?? []).filter((r: any) => r.ok);
  const lastAer = okRuns[0];

  return (
    <>
      <div className="head"><div><h1>Settings</h1></div></div>
      <div className="grid g2" style={{ alignItems: 'start' }}>
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Phone notifications</h2>{perm === 'granted' ? <span className="pill green">On</span> : <span className="pill">Off</span>}</div>
            <div className="sheet-b stack">
              {isIOS && !standalone ? (
                <div className="note">On iPhone: tap <b>Share</b> → <b>Add to Home Screen</b>, open Service Road Ops from the new icon, then come back here and turn notifications on.</div>
              ) : perm === 'unsupported' ? (
                <div className="note">This browser can't receive notifications. Try Chrome or Safari on your phone.</div>
              ) : (
                <button className="btn" onClick={enablePush} disabled={busy === 'push'}>{perm === 'granted' ? 'Reconnect this device' : 'Turn on notifications'}</button>
              )}
              <button className="btn ghost" onClick={test} disabled={busy === 'test'}>Send me a test (email + phone)</button>
              <p className="tiny mute" style={{ margin: 0 }}>Dispatch reports and the 6:15 AM brief go to {user?.email}. Text messages switch on when Azure enables phone numbers on the subscription.</p>
            </div>
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>You</h2><span className="pill">{meta?.role ?? user?.role}</span></div>
            <div className="sheet-b stack small">
              <div><span className="mute">Name</span> · {user?.name || '—'}</div>
              <div><span className="mute">Email</span> · {user?.email}</div>
              <div><span className="mute">Company</span> · {meta?.company.name ?? user?.company ?? '—'}</div>
              <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={signOut}>Sign out</button>
            </div>
          </div>
          {/* Demo guests can't read members, test accounts or the audit log; don't ask. */}
          {!user?.id.startsWith('guest-') && <><TeamRoles /><TestAccounts /></>}
          <AiAccess />
          {!user?.id.startsWith('guest-') && <AuditLog />}
          <CompanyRules />
          <SampleData />
        </div>

        <div className="stack" style={{ gap: 14 }}>
        <div className="sheet">
          <div className="sheet-h"><h2>Connections</h2></div>
          <table className="log"><tbody>
            <tr><td><b>AER ST1 well licences</b><div className="tiny mute">Daily public file · new licences by licensee, field, depth</div></td><td className="n"><span className="pill green">Live</span></td></tr>
            <tr><td><b>AER ST49 drilling activity</b><div className="tiny mute">Daily public file · spuds, contractors, rig numbers</div>{lastAer && <div className="tiny faint">Last run {when(lastAer.ran_at)}</div>}</td><td className="n"><span className="pill green">Live</span></td></tr>
            <tr><td><b>Petrinex facilities</b><div className="tiny mute">125,113 facilities, owners, legal land locations · snapshot Oct 8</div></td><td className="n"><span className="pill green">Loaded</span></td></tr>
            <tr><td><b>Facility Explorer team notes</b><div className="tiny mute">Contacts, stars, turnarounds from explorer-stage{conn?.explorer ? ` · ${conn.explorer.contacts} contacts, ${conn.explorer.marks} marks` : ''}</div></td><td className="n"><span className="pill green">Linked</span></td></tr>
            <tr><td><b>Azure AI Foundry</b><div className="tiny mute">Claude Haiku 5.5 retrieves · Claude Opus 5.5 writes · GPT-6.1 Terra briefs</div></td><td className="n"><span className="pill green">Live</span></td></tr>
            <tr><td><b>Azure Maps</b><div className="tiny mute">Satellite + road tiles, truck routing, best stop order</div></td><td className="n"><span className="pill green">Live</span></td></tr>
            <tr><td><b>Email</b><div className="tiny mute">Azure Communication Services · mail.example.com (SPF + DKIM verified)</div></td><td className="n"><span className="pill green">Live</span></td></tr>
            <tr><td><b>Text messages</b><div className="tiny mute">Azure or an Android phone · texts to crews and customers, replies back to the job · <Link to="/settings/sms">Texts and test</Link></div></td><td className="n"><Link to="/settings/sms" className="pill amber">Set up</Link></td></tr>
            <tr><td><b>FieldCap</b><div className="tiny mute">No public API. Import a ticket export (CSV) now; live sync once FieldCap grants API access.{conn?.tickets?.n ? ` · ${conn.tickets.n} tickets imported` : ''}</div>
              <label className="btn ghost sm" style={{ marginTop: 8 }}>Import CSV<input type="file" accept=".csv,text/csv" hidden onChange={e => e.target.files?.[0] && upload(e.target.files[0])} /></label>
              {csvMsg && <div className="tiny" style={{ marginTop: 6 }}>{csvMsg}</div>}
            </td><td className="n"><span className="pill amber">CSV</span></td></tr>
          </tbody></table>
          {user?.role === 'owner' && <div className="sheet-b"><button className="btn ghost sm" onClick={ingest} disabled={busy === 'ingest'}>{busy === 'ingest' ? 'Refreshing…' : 'Refresh AER data now'}</button></div>}
        </div>
        <TypeRules />
        </div>
      </div>
    </>
  );
}
