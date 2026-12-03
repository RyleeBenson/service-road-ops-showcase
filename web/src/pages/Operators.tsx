import { useEffect, useState } from 'react';
import { api, title, when, fmtInt } from '../api';
import { useRoute, Skeleton, Link, Icon } from '../ui';

export default function Operators() {
  const [days, setDays] = useState(30);
  const [d, setD] = useState<any>(null);
  const [q, setQ] = useState('');
  const { go } = useRoute();
  useEffect(() => { setD(null); api(`/api/operators?days=${days}`).then(setD); }, [days]);
  const list = (d?.operators ?? []).filter((o: any) => !q || o.operator.includes(q.toUpperCase()));
  const max = Math.max(1, ...(d?.operators ?? []).map((o: any) => o.score));
  return (
    <>
      <div className="head">
        <div><h1>Operators</h1></div>
        <div className="seg">{[7, 30, 90].map(n => <button key={n} className={days === n ? 'on' : ''} onClick={() => setDays(n)}>{n} days</button>)}</div>
      </div>
      <div className="sheet">
        <div className="sheet-h"><input className="input" style={{ maxWidth: 320 }} placeholder="Filter operators" value={q} onChange={e => setQ(e.target.value)} /><span className="tiny mute">Score = licences + 2×spuds + 3×rigs</span></div>
        {!d ? <Skeleton rows={10} /> : (
          <div className="scroll-x"><table className="log">
            <thead><tr><th>#</th><th>Operator</th><th className="n">Licences</th><th className="n">Horizontal</th><th className="n">Spuds</th><th className="n">Rigs</th><th>Where</th><th>Activity</th></tr></thead>
            <tbody>{list.map((o: any, i: number) => (
              <tr key={o.operator} className="click" onClick={() => go(`/operators/${encodeURIComponent(o.operator)}`)}>
                <td className="mute">{i + 1}</td>
                <td><b style={{ fontWeight: 600 }}>{title(o.operator)}</b><div className="tiny mute">{(o.substances || '').split(',').slice(0, 2).join(' · ')}</div></td>
                <td className="n">{o.licences}</td><td className="n">{o.hz}</td><td className="n">{o.spuds}</td><td className="n">{o.rigs}</td>
                <td className="small mute" style={{ maxWidth: 220 }}>{(o.fields || o.areas || '').split(',').filter(Boolean).slice(0, 3).map(title).join(', ')}</td>
                <td style={{ width: 120 }}><div className="meter"><i style={{ width: `${(o.score / max) * 100}%`, background: 'var(--amber)' }} /></div></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}

export function OperatorDetail({ name }: { name: string }) {
  const [d, setD] = useState<any>(null);
  const { go } = useRoute();
  useEffect(() => { api(`/api/operators/${encodeURIComponent(name)}`).then(setD); }, [name]);
  const facTotal = (d?.facilities ?? []).reduce((a: number, f: any) => a + f.n, 0);
  const contractors = Object.entries((d?.spuds ?? []).reduce((m: any, s: any) => { if (s.contractor) m[s.contractor] = (m[s.contractor] || 0) + 1; return m; }, {})).sort((a: any, b: any) => b[1] - a[1]);
  return (
    <>
      <div className="head">
        <div><Link to="/operators" className="small mute">← Operators</Link><h1 style={{ marginTop: 6 }}>{title(name)}</h1><p>Everything public about this producer, plus your own history with them.</p></div>
        <button className="btn" onClick={() => go(`/dispatch?q=${encodeURIComponent(`Build a sales call plan for ${title(name)}: where they are drilling now (newest licences and spuds), which of their active facilities are near that activity, who we know there, and the best order to visit.`)}`)}>{Icon.ask} Sales plan for them</button>
      </div>
      {!d ? <Skeleton rows={8} /> : (
        <>
          <div className="grid g4">
            <div className="sheet stat"><div className="eyebrow">Facilities</div><div className="v">{fmtInt(facTotal)}</div><div className="d">Petrinex</div></div>
            <div className="sheet stat"><div className="eyebrow">Recent licences</div><div className="v">{d.licences.length}</div><div className="d">AER ST1</div></div>
            <div className="sheet stat"><div className="eyebrow">Recent spuds</div><div className="v">{d.spuds.length}</div><div className="d">AER ST49</div></div>
            <div className="sheet stat"><div className="eyebrow">Our tickets</div><div className="v">{d.tickets.length}</div><div className="d">FieldCap import</div></div>
          </div>
          <div className="grid g2" style={{ marginTop: 14, alignItems: 'start' }}>
            <div className="sheet"><div className="sheet-h"><h2>Newest licences</h2></div>
              {d.licences.length === 0 ? <div className="empty small">None in the current window.</div> : (
                <table className="log"><tbody>{d.licences.slice(0, 15).map((l: any) => (
                  <tr key={l.licence}><td><div>{l.well_name}</div><div className="tiny mute mono">{l.surface_lsd} · {l.substance} · {l.drilling} · {l.projected_depth_m ?? '?'} m</div></td><td className="n small mute">{when(l.issued_date)}</td></tr>))}</tbody></table>)}
            </div>
            <div className="stack" style={{ gap: 14 }}>
              <div className="sheet"><div className="sheet-h"><h2>Rigs working for them</h2></div>
                {contractors.length === 0 ? <div className="empty small">No spuds in the current window.</div> : (
                  <table className="log"><tbody>{contractors.map(([c, n]: any) => <tr key={c}><td>{c}</td><td className="n">{n} wells</td></tr>)}</tbody></table>)}
              </div>
              <div className="sheet"><div className="sheet-h"><h2>Facilities by type</h2></div>
                <table className="log"><tbody>{d.facilities.slice(0, 10).map((f: any) => <tr key={f.type + f.status}><td>{f.type} <span className="tiny mute">{f.status}</span></td><td className="n">{fmtInt(f.n)}</td></tr>)}</tbody></table>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
