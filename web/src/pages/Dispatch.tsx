import { useState } from 'react';
import { stream } from '../api';
import { useRoute, Icon } from '../ui';

const EXAMPLES = [
  'Plan tomorrow for a two-person crew out of Drayton Valley: the 6 most worthwhile active batteries near new drilling, in the best order, with who to call.',
  'Who are the 5 most active operators in the Montney and Peace Country this month, and which rigs are working for them?',
  'Build a sales call plan for Tamarack Valley Energy around their newest wells.',
  'Which operators licensed horizontal oil wells near Red Deer in the last two weeks, and where are their closest gas plants?',
];

export default function Dispatch() {
  const { go } = useRoute();
  const initial = new URLSearchParams(location.search).get('q') ?? '';
  const [q, setQ] = useState(initial);
  const [origin, setOrigin] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function useMyLocation() {
    navigator.geolocation?.getCurrentPosition(
      p => setOrigin({ lat: +p.coords.latitude.toFixed(5), lon: +p.coords.longitude.toFixed(5), label: 'My location' }),
      () => setError('Location was blocked. Type a starting town in your request instead.'),
      { enableHighAccuracy: false, timeout: 8000 });
  }

  async function run() {
    if (q.trim().length < 4) return;
    setBusy(true); setSteps([]); setError('');
    try {
      await stream('/api/dispatch', { question: q, origin }, e => {
        if (e.step) setSteps(s => [...s, e.step]);
        if (e.error) setError(e.error);
        if (e.done) go(`/r/${e.id}`);
      });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <>
      <div className="head"><div><h1>Dispatch</h1></div></div>
      <div className="grid report-grid" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr)' }}>
        <div className="stack" style={{ gap: 14 }}>
          <div className="ask">
            <textarea className="input" placeholder="e.g. Plan a day of battery visits near Drayton Valley, starting from our Edmonton yard." value={q} onChange={e => setQ(e.target.value)} disabled={busy}
              onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run(); }} />
            <div className="bar">
              <button className={`btn ghost sm`} onClick={useMyLocation} disabled={busy} title="Start the route from where you are">{Icon.locate}{origin ? 'From my location ✓' : 'Start from me'}</button>
              <span className="sp" />
              <button className="btn" onClick={run} disabled={busy || q.trim().length < 4}>{busy ? <><span className="spinner light" style={{ marginRight: 6 }} />Working</> : <>Run {Icon.arrow}</>}</button>
            </div>
          </div>
          {error && <div className="err">{error}</div>}
          {(busy || steps.length > 0) && (
            <div className="sheet"><div className="sheet-h"><h2>Working</h2><span className="tiny mute">usually 30–90 seconds</span></div>
              <div className="sheet-b"><ul className="steps">
                {steps.map((s, i) => <li key={i} className={i === steps.length - 1 && busy ? 'now' : 'done'}><span className="tick">{i === steps.length - 1 && busy ? '' : '✓'}</span><span>{s[0].toUpperCase() + s.slice(1)}</span></li>)}
              </ul></div>
            </div>
          )}
        </div>
        <div className="stack" style={{ gap: 14 }}>
          <div className="sheet"><div className="sheet-h"><h2>Try one</h2></div>
            <div className="sheet-b chips" style={{ flexDirection: 'column' }}>{EXAMPLES.map(x => <button key={x} className="chip" onClick={() => setQ(x)} disabled={busy}>{x}</button>)}</div>
          </div>
          <div className="sheet sheet-b small mute">
            <div className="eyebrow" style={{ marginBottom: 8 }}>How it stays honest</div>
            <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
              <li><b>Claude Haiku 5.5</b> searches the data and logs every record it finds as numbered evidence.</li>
              <li><b>Claude Opus 5.5</b> writes the report from that evidence only, citing it line by line.</li>
              <li>The server rejects any claim or stop that doesn't match real evidence and lists what's missing.</li>
              <li><b>Azure Maps</b> sets the visiting order and real truck drive times.</li>
            </ol>
          </div>
        </div>
      </div>
    </>
  );
}
