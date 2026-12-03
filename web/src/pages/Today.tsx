import { useEffect, useState } from 'react';
import { api, fmtInt, title, when } from '../api';
import { Link, useRoute, useSession, Skeleton, Icon } from '../ui';

export default function Today() {
  const { user } = useSession();
  const { go } = useRoute();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api('/api/overview').then(setD).catch(e => setErr(e.message)); }, []);
  const maxOp = Math.max(1, ...(d?.operators ?? []).map((o: any) => o.spuds));
  const lastIngest = d?.ingest?.map((r: any) => r.at).sort().at(-1);
  const pushOn = typeof Notification !== 'undefined' && Notification.permission === 'granted';

  return (
    <>
      <div className="head">
        <div>
          <div className="eyebrow">{new Date().toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' })}</div>
          <h1 style={{ marginTop: 6 }}>Market activity</h1>
          <p>What's moving in the Alberta patch, from this morning's AER files.</p>
        </div>
        <Link to="/dispatch" className="btn">{Icon.ask} Plan a dispatch</Link>
      </div>

      {!pushOn && <div className="note" style={{ marginBottom: 14 }}>Get reports on your phone: <Link to="/settings"><b>turn on notifications</b></Link>. On iPhone, add this page to your Home Screen first (Share → Add to Home Screen).</div>}
      {err && <div className="err">{err}</div>}

      <div className="grid g4">
        <div className="sheet stat"><div className="eyebrow">New licences · 7 d</div><div className="v">{d ? fmtInt(d.licences7) : '–'}</div><div className="d">AER ST1</div></div>
        <div className="sheet stat"><div className="eyebrow">Wells spudded · 7 d</div><div className="v">{d ? fmtInt(d.spuds7) : '–'}</div><div className="d">AER ST49</div></div>
        <div className="sheet stat"><div className="eyebrow">Rigs seen · 7 d</div><div className="v">{d ? fmtInt(d.rigs7) : '–'}</div><div className="d">distinct contractor rigs</div></div>
        <div className="sheet stat"><div className="eyebrow">Facilities mapped</div><div className="v">{d ? fmtInt(d.facilities) : '–'}</div><div className="d">Petrinex, with owners</div></div>
      </div>

      <div className="grid g2" style={{ marginTop: 14, alignItems: 'start' }}>
        <div className="sheet">
          <div className="sheet-h"><h2>Most active operators · 30 days</h2><Link to="/operators" className="small mute">All operators</Link></div>
          {!d ? <Skeleton rows={6} /> : (
            <table className="log"><thead><tr><th>Operator</th><th className="n">Spuds</th><th className="n">Rigs</th><th className="n">Licences</th></tr></thead>
              <tbody>{d.operators.map((o: any) => (
                <tr key={o.operator} className="click" onClick={() => go(`/operators/${encodeURIComponent(o.operator)}`)}>
                  <td><div>{title(o.operator)}</div><div className="meter" style={{ marginTop: 5, maxWidth: 220 }}><i style={{ width: `${(o.spuds / maxOp) * 100}%` }} /></div></td>
                  <td className="n">{o.spuds}</td><td className="n">{o.rigs}</td><td className="n">{o.licences}</td>
                </tr>))}</tbody></table>
          )}
        </div>
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet">
            <div className="sheet-h"><h2>Busiest drilling contractors</h2><span className="tiny mute">30 days</span></div>
            {!d ? <Skeleton rows={4} /> : (
              <table className="log"><tbody>{d.contractors.map((c: any) => (
                <tr key={c.contractor}><td>{c.contractor}</td><td className="n mute small">{c.rigs} rigs</td><td className="n">{c.n} wells</td></tr>))}</tbody></table>
            )}
          </div>
          <div className="sheet">
            <div className="sheet-h"><h2>Your recent reports</h2><Link to="/reports" className="small mute">All</Link></div>
            {!d ? <Skeleton rows={3} /> : d.reports.length === 0 ? (
              <div className="empty small">No reports yet. <Link to="/dispatch"><b>Ask for your first one</b></Link>, e.g. "Plan a day of battery visits near Drayton Valley."</div>
            ) : (
              <table className="log"><tbody>{d.reports.map((r: any) => (
                <tr key={r.id} className="click" onClick={() => go(`/r/${r.id}`)}><td>{r.title}</td><td className="n mute small">{when(r.created_at)}</td></tr>))}</tbody></table>
            )}
          </div>
          <div className="tiny faint">AER data last refreshed {lastIngest ? when(lastIngest) : '—'} · refreshes daily at 5:30 AM MT · <a href="https://www.aer.ca/data-and-performance-reports/statistical-reports/st49" target="_blank" rel="noreferrer">source</a></div>
        </div>
      </div>
    </>
  );
}
