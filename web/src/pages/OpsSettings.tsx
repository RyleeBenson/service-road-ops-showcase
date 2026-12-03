// Settings for operations: who has which role, what each unit type needs, and the sample data switch.
import { useEffect, useState } from 'react';
import { api, setViewAs } from '../api';
import { toast } from '../ui';
import { useMeta, can } from '../ops';

const ROLES: [string, string][] = [['owner', 'Owner'], ['dispatcher', 'Dispatcher'], ['office', 'Office'], ['field', 'Field'], ['sales', 'Sales']];
const MEMBER_ROLES: [string, string][] = [...ROLES, ['customer', 'Customer']];

export function TeamRoles() {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null);
  const [people, setPeople] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [inv, setInv] = useState({ email: '', role: 'dispatcher' });
  const load = () => api('/api/ops/members').then(setD);
  useEffect(() => { if (!can(meta, 'people.write')) return; load().catch(() => {}); api('/api/ops/people').then(r => setPeople(r.people)).catch(() => {}); api('/api/ops/customers').then(r => setCustomers(r.customers)).catch(() => {}); }, []);
  if (!can(meta, 'people.write')) return null;
  const admin = can(meta, 'admin');
  async function invite(e: React.FormEvent) { e.preventDefault(); try { await api('/api/ops/members/invite', { method: 'POST', json: inv }); toast(`Added. ${inv.email} joins as ${inv.role} when they sign in.`); setInv({ ...inv, email: '' }); load(); } catch (err: any) { toast(err.message); } }
  async function uninvite(email: string) { try { await api(`/api/ops/members/invite/${encodeURIComponent(email)}`, { method: 'DELETE' }); toast('Removed.'); load(); } catch (err: any) { toast(err.message); } }
  async function set(userId: string, body: any) { try { await api(`/api/ops/members/${userId}`, { method: 'PATCH', json: body }); toast('Saved.'); load(); } catch (e: any) { toast(e.message); } }
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Team and roles</h2><span className="tiny mute">{d?.members.length ?? ''} signed up</span></div>
      <table className="log cards team"><tbody>{(d?.members ?? []).map((m: any) => (
        <tr key={m.id}>
          <td>{m.name || m.email}<div className="tiny mute">{m.email}</div>{m.role === 'customer' && !m.customer_id && <span className="pill amber">Waiting for access</span>}</td>
          <td style={{ width: 150 }}>{admin ? <select className="select sm" style={{ maxWidth: "none" }}  value={m.role} onChange={e => set(m.id, { role: e.target.value })}>{MEMBER_ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select> : <span className="pill">{m.role}</span>}</td>
          <td style={{ width: 210 }}>{admin && m.role === 'customer' ? <select className="select sm" style={{ maxWidth: "none" }}  value={m.customer_id ?? ''} onChange={e => set(m.id, { customer_id: e.target.value || null })}><option value="">Which customer?</option>{customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select> : admin ? <select className="select sm" style={{ maxWidth: "none" }}  value={m.person_id ?? ''} onChange={e => set(m.id, { person_id: e.target.value || null })} title="Links this sign-in to an employee, so their crew sheet reaches their phone"><option value="">Not linked to an employee</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select> : null}</td>
        </tr>))}
        {(d?.invites ?? []).map((i: any) => (
        <tr key={`inv-${i.email}`}>
          <td>{i.email}<div className="tiny mute">Added by {i.invited_by || 'an owner'}</div><span className="pill">Hasn't signed in yet</span></td>
          <td style={{ width: 150 }} className="small">{MEMBER_ROLES.find(([k]) => k === i.role)?.[1] ?? i.role}</td>
          <td style={{ width: 210 }}>{admin && <button className="btn ghost sm" onClick={() => uninvite(i.email)}>Remove</button>}</td>
        </tr>))}</tbody></table>
      {admin && <form className="sheet-b row wrap" onSubmit={invite} style={{ gap: 8 }}>
        <input className="input sm" style={{ flex: 2, minWidth: 200 }} type="email" required aria-label="Email of the person to add" placeholder="Add someone by email" value={inv.email} onChange={e => setInv({ ...inv, email: e.target.value })} />
        <select className="select sm" aria-label="Their role" value={inv.role} onChange={e => setInv({ ...inv, role: e.target.value })}>{MEMBER_ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <button className="btn sm">Add</button>
        <span className="tiny mute" style={{ flexBasis: '100%' }}>They get an email and join with this role the first time they sign in with that address. For a customer, pick which customer they are in this list after they sign in.</span>
      </form>}
      <div className="sheet-b tiny mute">Owner: everything. Dispatcher: books the board, fleet and crews. Office: jobs, customers and people. Field: sees the board and their own day. Sales: market data and customers. Customer: only their own company's jobs, sites and tickets. Add teammates by email above; they join with that role when they sign in with that address. You can change anyone's role here. Link field staff to their employee record so their crew sheet is pushed to their phone.</div>
    </div>
  );
}

export function TypeRules() {
  const { meta, reload } = useMeta();
  const [edit, setEdit] = useState<string>('');
  const [f, setF] = useState<any>({});
  if (!meta) return null;
  const write = can(meta, 'fleet.write');
  async function save() {
    try { await api(`/api/ops/types/${edit}`, { method: 'PATCH', json: { ...f, tickets: String(f.tickets).split(',').map((s: string) => s.trim()).filter(Boolean) } }); toast('Saved. Qualification checks use this now.'); setEdit(''); reload(); } catch (e: any) { toast(e.message); }
  }
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Unit types and who can run them</h2></div>
      <table className="log"><tbody>{meta.types.map(t => edit === t.code ? (
        <tr key={t.code}><td colSpan={3}>
          <div className="stack" style={{ gap: 8 }}>
            <div className="two"><div className="field"><label>Name</label><input className="input" value={f.label} onChange={e => setF({ ...f, label: e.target.value })} /></div>
              <div className="field"><label>Licence class</label><select className="select" value={f.licence_class} onChange={e => setF({ ...f, licence_class: Number(e.target.value) })}>{[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>Class {n}</option>)}</select></div></div>
            <div className="field"><label>Required tickets (comma separated)</label><input className="input" value={f.tickets} onChange={e => setF({ ...f, tickets: e.target.value })} /></div>
            <div className="row wrap small"><label className="row"><input type="checkbox" checked={!!f.air_brake} onChange={e => setF({ ...f, air_brake: e.target.checked ? 1 : 0 })} /> Air brake (Q)</label>
              <label className="row"><input type="checkbox" checked={!!f.powered} onChange={e => setF({ ...f, powered: e.target.checked ? 1 : 0 })} /> Needs a driver</label>
              <label className="row">Crew <input className="input" style={{ width: 60 }} type="number" min={0} max={6} value={f.crew_size} onChange={e => setF({ ...f, crew_size: Number(e.target.value) })} /></label>
              <span className="sp" /><button className="btn ghost sm" onClick={() => setEdit('')}>Cancel</button><button className="btn sm" onClick={save}>Save</button></div>
          </div>
        </td></tr>
      ) : (
        <tr key={t.code} className={write ? 'click' : ''} onClick={() => { if (!write) return; setEdit(t.code); setF({ ...t, tickets: JSON.parse(t.tickets).join(', ') }); }}>
          <td><b>{t.label}</b><div className="tiny mute">{t.powered ? `crew of ${t.crew_size}` : 'towed / no driver'}</div></td>
          <td className="small">{t.powered ? `Class ${t.licence_class}${t.air_brake ? ' + Q' : ''}` : '—'}</td>
          <td className="small mute">{JSON.parse(t.tickets).join(', ') || '—'}</td>
        </tr>
      ))}</tbody></table>
      <div className="sheet-b tiny mute">The board only offers people who hold the licence class and every ticket listed, valid on the day of the job. Tap a type to change it.</div>
    </div>
  );
}

export function SampleData() {
  const { meta, reload } = useMeta();
  const [busy, setBusy] = useState(false);
  if (!meta || !can(meta, 'admin')) return null;
  async function load() { if (!confirm('Load the sample fleet, crew and week of jobs? Existing sample rows are replaced; your real data is untouched.')) return; setBusy(true); try { const r = await api('/api/ops/admin/sample', { method: 'POST' }); toast(`Sample loaded: ${r.units} units, ${r.people} people.`); reload(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  async function clear() { if (!confirm('Remove all sample units, people, customers, jobs and bookings? Real data you imported stays.')) return; setBusy(true); try { await api('/api/ops/admin/sample', { method: 'DELETE' }); toast('Sample data removed.'); reload(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Sample data</h2>{meta.sample ? <span className="sample-flag">Loaded</span> : <span className="pill">Off</span>}</div>
      <div className="sheet-b stack small">
        <div className="mute">An invented 25-unit fleet, 23 people and a week of jobs at real Petrinex facilities, for trying the board before the real lists arrive. Every sample row is marked and removed in one step.</div>
        <div className="row wrap"><button className="btn ghost sm" onClick={load} disabled={busy}>{meta.sample ? 'Reset sample week to today' : 'Load sample data'}</button>{meta.sample && <button className="btn ghost sm" onClick={clear} disabled={busy} style={{ color: 'var(--red)' }}>Remove sample data</button>}</div>
      </div>
    </div>
  );
}

/** Owner tool: preview the app as any role, as a specific employee or customer. The server enforces it. */
export function ViewAsPicker() {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState('dispatcher');
  const [people, setPeople] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [who, setWho] = useState('');
  useEffect(() => { if (open) { api('/api/ops/people').then(r => setPeople(r.people)); api('/api/ops/customers').then(r => setCustomers(r.customers)); } }, [open]);
  if (!open) return <button className="navlink" style={{ border: 0, background: 'transparent', width: '100%', textAlign: 'left' }} onClick={() => setOpen(true)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>View as…</button>;
  const list = role === 'field' ? people : role === 'customer' ? customers : [];
  const go = () => {
    const label = role === 'field' ? `Field · ${people.find(p => p.id === who)?.name ?? 'no person'}` : role === 'customer' ? `Customer · ${customers.find(c => c.id === who)?.name}` : role[0].toUpperCase() + role.slice(1);
    setViewAs({ role, ...(role === 'field' && who ? { person: who } : {}), ...(role === 'customer' ? { customer: who } : {}), label });
  };
  return (
    <div className="viewas">
      <div className="eyebrow">See the app as</div>
      <select className="select" style={{ fontSize: 13 }} value={role} onChange={e => { setRole(e.target.value); setWho(''); }}>
        {ROLES.filter(([k]) => k !== 'owner').map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="customer">Customer</option>
      </select>
      {list.length > 0 && <select className="select" style={{ fontSize: 13 }} value={who} onChange={e => setWho(e.target.value)}><option value="">{role === 'field' ? 'Which employee?' : 'Which customer?'}</option>{list.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
      <div className="row"><button className="btn ghost sm" onClick={() => setOpen(false)}>Cancel</button><button className="btn sm" disabled={(role === 'customer' || role === 'field') && !who} onClick={go}>View</button></div>
    </div>
  );
}

export function CompanyRules() {
  const { meta, reload } = useMeta();
  if (!meta || !can(meta, 'admin')) return null;
  const s = meta.settings;
  async function save(patch: any) { try { await api('/api/ops/settings', { method: 'PATCH', json: patch }); toast('Saved.'); reload(); } catch (e: any) { toast(e.message); } }
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Dispatch rules</h2></div>
      <div className="sheet-b stack small">
        <label className="row"><input type="checkbox" checked={!!(s as any).teamLock} onChange={e => save({ teamLock: e.target.checked }).then(() => { location.href = '/'; })} /><span><b>Keep everyone in Team mode</b>. Market screens (facilities, market activity, AI reports) are switched off for the whole company, on the server. Team dashboards and everything about your own trucks and people stay on.</span></label>
        <label className="row"><input type="checkbox" checked={!!s.autoSheets} onChange={e => save({ autoSheets: e.target.checked })} /><span><b>Send tomorrow's crew sheets automatically</b> every evening at 7 PM (8 PM in summer). People linked to an employee get a phone notification; everyone else's sheet is ready to print.</span></label>
        <div className="row wrap">
          <label className="row">Warn above <input className="input" style={{ width: 64 }} type="number" defaultValue={s.warnHours} onBlur={e => save({ warnHours: e.target.value })} /> h/day</label>
          <label className="row">Block above <input className="input" style={{ width: 64 }} type="number" defaultValue={s.maxHours} onBlur={e => save({ maxHours: e.target.value })} /> h/day</label>
          <label className="row">Ticket warning <input className="input" style={{ width: 64 }} type="number" defaultValue={s.expiryWarnDays} onBlur={e => save({ expiryWarnDays: e.target.value })} /> days</label>
        </div>
      </div>
    </div>
  );
}

/** Owner tool: real test sign-ins for every role, to check exactly what each person can see and do. */
export function TestAccounts() {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [links, setLinks] = useState<Record<string, string>>({});
  const load = () => api('/api/ops/test-accounts').then(setD).catch(() => setD({ accounts: [] }));
  useEffect(() => { if (can(meta, 'admin') && !meta?.viewing) load(); }, []);
  if (!meta || !can(meta, 'admin') || meta.viewing) return null;
  async function create() { setBusy(true); try { await api('/api/ops/test-accounts', { method: 'POST', json: {} }); toast('Test accounts ready.'); load(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  async function link(id: string) { try { const r = await api(`/api/ops/test-accounts/${id}/link`, { method: 'POST' }); setLinks(l => ({ ...l, [id]: r.url })); await navigator.clipboard?.writeText(r.url).catch(() => {}); toast('Sign-in link copied. Open it in a private window or on another phone.'); } catch (e: any) { toast(e.message); } }
  async function remove() { if (!confirm('Remove all test accounts and their sign-ins?')) return; await api('/api/ops/test-accounts', { method: 'DELETE' }); setLinks({}); load(); }
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Test accounts</h2><span className="tiny mute">one real sign-in per role</span></div>
      {!d ? <div className="sheet-b small mute">Loading…</div> : d.accounts.length === 0 ? (
        <div className="sheet-b stack small"><div className="mute">Create a dispatcher, office, field, sales and customer login to check exactly what each role can see and do, with the server's real access rules. They use addresses that never receive email.</div><button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={create} disabled={busy}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Creating</> : 'Create test accounts'}</button></div>
      ) : <>
        <table className="log"><tbody>{d.accounts.map((a: any) => (
          <tr key={a.id}><td><b className="small">{a.role[0].toUpperCase() + a.role.slice(1)}</b><div className="tiny mute">{a.linked ? `as ${a.linked}` : a.name}</div>{links[a.id] && <input className="input" style={{ marginTop: 6, fontSize: 11.5 }} readOnly value={links[a.id]} onFocus={e => e.currentTarget.select()} />}</td>
            <td className="n"><button className="btn sm ghost" onClick={() => link(a.id)}>Copy sign-in link</button></td></tr>))}</tbody></table>
        <div className="sheet-b row small"><span className="mute" style={{ flex: 1 }}>Links last 7 days. Open one in a private window, another browser or a phone, so you stay signed in here.</span><button className="btn sm ghost" onClick={create} disabled={busy}>Refresh</button><button className="btn sm ghost" style={{ color: 'var(--red)' }} onClick={remove}>Remove</button></div>
      </>}
    </div>
  );
}

/** Owner tool: what the AI assistant may look at, per role, with per-person overrides. Enforced on the server. */
export function AiAccess() {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null);
  const load = () => api('/api/ops/ai-policy').then(setD).catch(() => {});
  useEffect(() => { if (can(meta, 'admin') && !meta?.viewing) load(); }, []);
  if (!meta || !can(meta, 'admin') || meta.viewing || !d) return null;
  async function save(scope: string, key: string, enabled: boolean, areas: string[]) { await api('/api/ops/ai-policy', { method: 'PUT', json: { scope, key, enabled, areas } }); load(); }
  async function clear(key: string) { await api('/api/ops/ai-policy', { method: 'PUT', json: { scope: 'user', key, clear: true } }); load(); }
  const flip = (list: string[], a: string) => list.includes(a) ? list.filter(x => x !== a) : [...list, a];
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>AI access</h2><span className="tiny mute">what the assistant may look at for each person</span></div>
      <div className="scroll-x"><table className="log ai-grid"><thead><tr><th>Role</th><th>On</th>{d.areas.map(([k, l]: any) => <th key={k} title={l}>{l.split(' ')[0].replace(/,$/, '')}</th>)}</tr></thead>
        <tbody>{d.roles.map((r: any) => (
          <tr key={r.role}><td><b className="small">{r.role[0].toUpperCase() + r.role.slice(1)}</b></td>
            <td><input type="checkbox" checked={r.enabled} onChange={() => save('role', r.role, !r.enabled, r.areas)} /></td>
            {d.areas.map(([k]: any) => <td key={k}><input type="checkbox" disabled={!r.enabled} checked={r.areas.includes(k)} onChange={() => save('role', r.role, r.enabled, flip(r.areas, k))} /></td>)}
          </tr>))}</tbody></table></div>
      <div className="sheet-b stack small">
        <div className="eyebrow">Per person</div>
        {d.users.filter((u: any) => u.role !== 'owner').map((u: any) => (
          <div key={u.id} className="row"><span style={{ flex: 1 }}>{u.name} <span className="tiny mute">{u.role}</span></span>
            {u.override ? <><span className={`pill ${u.override.enabled ? 'amber' : 'red'}`}>{u.override.enabled ? 'Custom access' : 'Assistant off'}</span><button className="btn sm ghost" onClick={() => clear(u.id)}>Use role setting</button></>
              : <button className="btn sm ghost" onClick={() => save('user', u.id, false, [])}>Turn off for {u.name.split(' ')[0]}</button>}
          </div>))}
        <div className="tiny mute">The assistant can never see more than the person's role allows; these settings narrow it further. Changes apply to the next question.</div>
      </div>
    </div>
  );
}

/** Owner tool: the audit log. Every change anyone made, and every question asked of the AI, newest first. */
export function AuditLog() {
  const { meta } = useMeta();
  const [rows, setRows] = useState<any[] | null>(null);
  const [days, setDays] = useState(7);
  const from = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  useEffect(() => { if (can(meta, 'admin') && !meta?.viewing) api(`/api/ops/audit?from=${from}`).then(d => setRows(d.rows)).catch(() => setRows([])); }, [days]);
  if (!meta || !can(meta, 'admin') || meta.viewing || !rows) return null;
  const when = (s: string) => new Date(s).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <div className="sheet">
      <div className="sheet-h"><h2>Audit log</h2><span className="tiny mute">every change and every AI question</span><span className="sp" />
        <select className="input sm" value={days} onChange={e => setDays(+e.target.value)} aria-label="How far back"><option value={1}>Today</option><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option></select>
        <a className="btn ghost sm" href={`/api/ops/audit/csv?from=${from}`}>Export CSV</a></div>
      {rows.length ? <div className="scroll-x"><table className="log"><thead><tr><th>When</th><th>Who</th><th>What</th><th>By</th></tr></thead>
        <tbody>{rows.slice(0, 300).map(r => <tr key={r.id}><td className="tiny nowrap">{when(r.at)}</td><td className="small">{r.actor}<div className="tiny mute">{r.role}{r.viewing ? ` · as ${r.viewing}` : ''}</div></td><td className="small">{r.summary}</td><td className="tiny">{r.via === 'ai' ? 'AI' : 'Person'}</td></tr>)}</tbody></table></div>
        : <p className="mute small" style={{ padding: '4px 16px 16px' }}>Nothing in this period yet.</p>}
    </div>
  );
}
