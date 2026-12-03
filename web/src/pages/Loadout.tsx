// Load list for one booking, on the job page: what goes out, each crew member's answer, add/remove, send to crew,
// accept on someone's behalf, check back in. Same API as the phone app: /api/ops/loadout/*.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { toast } from '../ui';

const OFFER: Record<string, [string, string]> = { accepted: ['Accepted', 'green'], sent: ['Waiting', 'blue'], changes: ['Wants changes', 'amber'], declined: ['Can’t', 'red'] };
const ITEM: Record<string, [string, string]> = { planned: ['Planned', 'blue'], out: ['Out', 'green'], returned: ['Back', ''] };
const qn = (i: any) => `${i.kind === 'item' && i.qty !== 1 ? `${i.qty} x ` : ''}${i.name ?? '—'}`;

export function LoadoutPanel({ bookingId }: { bookingId: string }) {
  const [l, setL] = useState<any>(null); const [opts, setOpts] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(''); const [qty, setQty] = useState(1);
  const load = () => api(`/api/ops/loadout/booking/${bookingId}`).then(setL).catch(() => setL(null));
  useEffect(() => { load(); }, [bookingId]);
  if (!l) return null;
  const edit = !!l.canEdit;
  async function add() {
    const [kind, ref_id, from_place] = pick.split('|'); if (!kind) return;
    try { setL(await api(`/api/ops/loadout/booking/${bookingId}/items`, { method: 'POST', json: { kind, ref_id, from_place, qty } })); setPick(''); setQty(1); } catch (e: any) { toast(e.message); }
  }
  async function act(path: string, json: any = {}, ok = '') {
    setBusy(true);
    try { const r = await api(`/api/ops/loadout/booking/${bookingId}/${path}`, { method: 'POST', json }); setL(r.loadout ?? r); if (path === 'offer') { const good = ['logged', 'queued', 'sent', 'already accepted']; const ok = r.sent.filter((s: any) => good.includes(s.status)).map((s: any) => s.name.split(' ')[0]); const bad = r.sent.filter((s: any) => !good.includes(s.status)).map((s: any) => `${s.name.split(' ')[0]}: ${s.status === 'no phone' ? 'no mobile number on file' : s.status === 'blocked' ? 'opted out of texts' : 'didn’t send'}`); toast([ok.length ? `Sent to ${ok.join(' and ')}.` : '', ...bad].filter(Boolean).join(' ')); } else if (ok) toast(ok); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  const out = l.items.some((i: any) => i.status === 'out');
  const waiting = l.crew.find((c: any) => c.offer && c.offer.status !== 'accepted');
  return (
    <div className="sheet-b" style={{ borderTop: '1px solid var(--rule-2)', paddingTop: 10 }}>
      <div className="row small" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
        {l.crew.map((c: any) => { const o = c.offer ? OFFER[c.offer.status] : ['Not sent', '']; return <span key={c.person_id}><b>{c.name.split(' ')[0]}</b> <span className={`pill ${o[1]}`}>{o[0]}{c.offer?.via === 'text' ? ' · text' : ''}</span>{c.offer?.note && <span className="tiny" style={{ color: 'var(--amber)' }}> {c.offer.note}</span>}</span>; })}
      </div>
      {l.items.length === 0 ? <div className="tiny mute">Nothing extra on the load yet. Each person’s usual kit is added when you send it.</div> : (
        <table className="log dense"><tbody>{l.items.map((i: any) => (
          <tr key={i.id}>
            <td className="small">{qn(i)}{i.code && <span className="tiny mute mono"> {i.code}</span>}{i.from_name && <div className="tiny mute">from {i.from_name}</div>}{i.note && <div className="tiny" style={{ color: 'var(--amber)' }}>{i.note}</div>}</td>
            <td className="n"><span className={`pill ${ITEM[i.status]?.[1] ?? ''}`}>{ITEM[i.status]?.[0] ?? i.status}</span>{edit && i.status === 'planned' && <button className="linkbtn tiny" style={{ marginLeft: 6 }} onClick={async () => { try { setL(await api(`/api/ops/loadout/items/${i.id}`, { method: 'DELETE' })); } catch (e: any) { toast(e.message); } }}>Remove</button>}</td>
          </tr>))}</tbody></table>
      )}
      {edit && <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        <select className="input sm" style={{ flex: 1, minWidth: 200 }} value={pick} onFocus={() => !opts && api('/api/ops/loadout/options').then(setOpts)} onChange={e => setPick(e.target.value)}>
          <option value="">Add equipment, parts or a trailer…</option>
          {opts && <>
            <optgroup label="Equipment">{opts.assets.map((a: any) => <option key={a.id} value={`asset|${a.id}`} disabled={a.status !== 'in'}>{a.name}{a.status !== 'in' ? ` (${a.status})` : ''}</option>)}</optgroup>
            <optgroup label="Parts and supplies">{opts.items.map((i: any) => <option key={i.id + i.place_id} value={`item|${i.id}|${i.place_id}`}>{i.name} · {i.place} · {i.qty} on hand</option>)}</optgroup>
            <optgroup label="Trucks and trailers">{opts.units.map((u: any) => <option key={u.id} value={`unit|${u.id}`}>{u.name}</option>)}</optgroup>
          </>}
        </select>
        {pick.startsWith('item|') && <input className="input sm num" style={{ width: 60 }} type="number" min={1} value={qty} onChange={e => setQty(Number(e.target.value) || 1)} />}
        <button className="btn ghost sm" disabled={!pick} onClick={add}>Add</button>
        <span className="sp" />
        {out && <button className="btn ghost sm" disabled={busy} onClick={() => act('return', {}, 'Equipment checked back in.')}>Back in</button>}
        {waiting && <button className="btn ghost sm" disabled={busy} onClick={() => act('accept', { person_id: waiting.person_id }, `Accepted for ${waiting.name}.`)}>{waiting.name.split(' ')[0]} said yes on the phone</button>}
        <button className="btn sm" disabled={busy || !l.crew.length} onClick={() => act('offer')}>{l.crew.some((c: any) => c.offer) ? 'Send again' : 'Send to crew'}</button>
      </div>}
    </div>
  );
}
