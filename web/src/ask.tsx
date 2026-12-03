// "Ask anything": one AI box reachable from every screen (⌘K on desktop, the round button on phones).
// Answers come back with numbered evidence; each citation links to the record it came from.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import { useRoute, Icon } from './ui';
import { useMeta } from './ops';

let opener: (q?: string) => void = () => {};
export const openAsk = (q?: string) => opener(q);

const SUGGEST: Record<string, string[]> = {
  owner: ['What needs my attention today?', 'Any fuel card charges I should look at?', 'Which customer emails need a reply?', 'Which trucks sat idle last week?', 'Who has tickets expiring this month?', 'Which operators near us are drilling the most right now?'],
  dispatcher: ['Which jobs today still need a truck?', 'Which hydrovacs are free tomorrow?', 'Who can run a picker on Thursday?', 'What trucks are due for service this week?'],
  office: ['Which jobs are complete but not ticketed?', 'Who has tickets expiring this month?', 'What do we have booked for Whitecap this week?'],
  sales: ['Who should I call this week and why?', 'What deals have follow-ups overdue?', 'Which operators are spudding the most wells near Drayton Valley?'],
  field: ["What's my day tomorrow?", 'Which truck am I on today and where is the site?'],
  customer: ['What do I have booked this week?', 'Which truck is coming tomorrow?', 'Show my recent field tickets'],
};

/** Minimal markdown: **bold**, bullets, paragraphs, and [E1] citations as links. */
export function md(text: string, cite?: (id: string) => ReactNode): ReactNode[] {
  const inline = (s: string, k: number | string): ReactNode[] => s.split(/(\*\*.+?\*\*|\[E\d+(?:,\s*E\d+)*\])/g).map((p, i) => {
    if (/^\*\*.+\*\*$/.test(p)) return <b key={`${k}-${i}`}>{inline(p.slice(2, -2), `${k}-${i}`)}</b>;
    if (/^\[E\d/.test(p)) return cite ? <span key={`${k}-${i}`}>{p.slice(1, -1).split(/,\s*/).map(id => cite(id))}</span> : null;
    return p;
  });
  const out: ReactNode[] = []; let list: ReactNode[] = [];
  const flush = () => { if (list.length) { out.push(<ul key={`u${out.length}`} className="md-ul">{list}</ul>); list = []; } };
  text.split('\n').forEach((line, i) => {
    if (/^\s*[-•*]\s+/.test(line)) list.push(<li key={i}>{inline(line.replace(/^\s*[-•*]\s+/, ''), i)}</li>);
    else { flush(); if (line.trim()) out.push(/^#+\s/.test(line) ? <p key={i} className="md-h">{inline(line.replace(/^#+\s/, ''), i)}</p> : <p key={i} className="md-p">{inline(line, i)}</p>); }
  });
  flush();
  return out;
}

interface Turn { q: string; a?: string; evidence?: { id: string; summary: string; link?: string }[]; steps?: string[]; err?: string; cost?: number }

export function AskPanel() {
  const { meta } = useMeta();
  const { go } = useRoute();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { opener = (pre?: string) => { setOpen(true); if (pre) setTimeout(() => ask(pre), 50); else setTimeout(() => input.current?.focus(), 60); }; });
  useEffect(() => { const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(o => !o); setTimeout(() => input.current?.focus(), 60); } if (e.key === 'Escape') setOpen(false); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [turns, busy]);
  async function ask(text = q) {
    const question = text.trim(); if (!question || busy) return;
    setQ(''); setBusy(true);
    const history = turns.filter(t => t.a).slice(-3).map(t => ({ q: t.q, a: t.a! }));
    setTurns(t => [...t, { q: question }]);
    try {
      const r = await api('/api/ask', { method: 'POST', json: { question, history } });
      setTurns(t => t.map((x, i) => i === t.length - 1 ? { ...x, a: r.answer, evidence: r.evidence, steps: r.steps, cost: r.cost } : x));
    } catch (e: any) { setTurns(t => t.map((x, i) => i === t.length - 1 ? { ...x, err: e.message } : x)); }
    finally { setBusy(false); }
  }
  if (!meta) return null;
  const role = meta.role;
  return (
    <>
      <button className="ask-fab" onClick={() => openAsk()} aria-label="Ask anything" title="Ask anything (⌘K)">{Icon.spark}</button>
      {open && <>
        <div className="panel-back" onClick={() => setOpen(false)} />
        <div className="panel ask-panel" role="dialog" aria-label="Ask anything">
          <div className="panel-h"><div><div className="eyebrow">Ask{meta.viewing ? ` · as ${role}` : ''}</div><h2>About {role === 'customer' ? 'your work' : meta.company.name}</h2><div className="tiny mute">Answers come only from your records, and each fact links to its source. {role === 'customer' ? 'You see your own jobs only.' : 'It sees what your role can see.'}</div></div><button className="x" onClick={() => setOpen(false)} aria-label="Close">×</button></div>
          <div className="panel-b">
            {turns.length === 0 && <div className="stack" style={{ gap: 8 }}><div className="eyebrow">Try</div>{(SUGGEST[role] ?? SUGGEST.owner).map(s => <button key={s} className="chip" onClick={() => ask(s)}>{s}</button>)}</div>}
            {turns.map((t, i) => (
              <div key={i} className="ask-turn">
                <div className="ask-q">{t.q}</div>
                {t.err ? <div className="cf block"><i>!</i>{t.err}</div> : t.a ? (
                  <div className="ask-a">
                    {md(t.a, id => { const e = t.evidence?.find(x => x.id === id); return <a key={id} className="cite" title={e?.summary} href={e?.link ?? '#'} onClick={ev => { ev.preventDefault(); if (e?.link) { setOpen(false); go(e.link); } }}>{id.slice(1)}</a>; })}
                    {t.evidence && t.evidence.length > 0 && <div className="ask-src">Sources: {t.evidence.map(e => <a key={e.id} href={e.link ?? '#'} onClick={ev => { ev.preventDefault(); if (e.link) { setOpen(false); go(e.link); } }}><span className="cite">{e.id.slice(1)}</span> {e.summary}</a>)}</div>}
                  </div>
                ) : <Thinking />}
              </div>
            ))}
            <div ref={end} />
          </div>
          <div className="panel-f ask-f">
            <textarea ref={input} className="input" rows={1} placeholder={role === 'customer' ? 'e.g. Which truck is coming tomorrow?' : 'Ask about jobs, trucks, crews, email…'} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }} disabled={busy} />
            <button className="btn" onClick={() => ask()} disabled={busy || !q.trim()}>{busy ? <span className="spinner light" /> : 'Ask'}</button>
          </div>
        </div>
      </>}
    </>
  );
}

// Shown while the assistant works: three dots and a status line that moves through what it is reading.
function Thinking() {
  const steps = ['Reading the board', 'Checking trucks and crews', 'Looking through jobs and email', 'Writing the answer'];
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI(x => Math.min(x + 1, steps.length - 1)), 2200); return () => clearInterval(t); }, []);
  return <div className="ask-a mute small thinking"><span className="dots"><i /><i /><i /></span><span key={i} className="think-step">{steps[i]}…</span></div>;
}
