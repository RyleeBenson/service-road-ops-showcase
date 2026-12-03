// Peek cards: hover any person, truck, job or customer link (desktop) or tap it (phone) to see a compact
// listing: photo/map, status, contact, key facts, what's next, and the logbook by category.
import { type CSSProperties, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api';
import { useRoute } from './ui';

interface Card { entity: string; id: string; link: string; image?: string | null; avatar?: string; title: string; subtitle: string; status: { label: string; tone: string }; contact: { phone: string | null; email: string | null; name?: string } | null; facts: [string, string | number][]; alerts: string[]; next: { when: string; what: string; link: string | null }[]; logbook: { total: number; categories: { name: string; n: number }[]; latest: { at: string; category: string; title: string }[] } }
const cache = new Map<string, { at: number; card?: Card; err?: string }>();
const touch = () => matchMedia('(hover: none)').matches;

export function PeekLayer() {
  const { go } = useRoute();
  const [key, setKey] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [err, setErr] = useState('');
  const [sheet, setSheet] = useState(false);
  const [closing, setClosing] = useState(false);
  const [place, setPlace] = useState<CSSProperties | undefined>();
  const box = useRef<HTMLDivElement>(null);
  const showT = useRef<number>(0), hideT = useRef<number>(0), closeT = useRef<number>(0), overCard = useRef(false), openKey = useRef<string | null>(null);

  type Hit = { at: number; card?: Card; err?: string };
  const fetchCard = (k: string): Promise<Hit> => {
    const hit = cache.get(k);
    if (hit && Date.now() - hit.at < 60_000) return Promise.resolve(hit);
    const [entity, ...rest] = k.split(':');
    const p = api<Card>(`/api/ops/peek/${entity}/${encodeURIComponent(rest.join(':'))}`)
      .then((c): Hit => ({ at: Date.now(), card: c }), (e): Hit => ({ at: Date.now(), err: e.message as string }))
      .then(r => { cache.set(k, r); return r; });
    cache.set(k, { at: Date.now() - 59_000 }); // in flight: don't refetch, but let it expire quickly if it fails
    return p;
  };
  const show = (k: string, rect: DOMRect | null, asSheet: boolean) => {
    clearTimeout(closeT.current); setClosing(false);
    openKey.current = k; setKey(k); setAnchor(rect); setSheet(asSheet);
    const hit = cache.get(k);
    if (hit?.card || hit?.err) { setCard(hit.card ?? null); setErr(hit.err ?? ''); }
    else { setCard(null); setErr(''); }
    fetchCard(k).then(r => { if (openKey.current === k) { setCard(r.card ?? null); setErr(r.err ?? ''); } });
  };
  const hide = () => {
    if (!openKey.current) return;
    openKey.current = null; setClosing(true);
    closeT.current = window.setTimeout(() => { setKey(null); setClosing(false); setCard(null); }, 120);
  };

  useEffect(() => {
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const a = (e.target as HTMLElement).closest?.('[data-peek]') as HTMLElement | null;
      if (!a) return;
      const k = a.dataset.peek!;
      clearTimeout(hideT.current); clearTimeout(showT.current);
      if (openKey.current === k) return;
      fetchCard(k); // start loading now so the card is usually ready by the time it shows
      // Moving between neighbours while a card is open switches quickly; a fresh hover waits for intent.
      showT.current = window.setTimeout(() => show(k, a.getBoundingClientRect(), false), openKey.current ? 140 : 360);
    };
    const out = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest?.('[data-peek]')) return;
      clearTimeout(showT.current);
      hideT.current = window.setTimeout(() => { if (!overCard.current) hide(); }, 240);
    };
    const click = (e: MouseEvent) => { if ((e.target as HTMLElement).closest?.('a[href], [data-peek]') && !box.current?.contains(e.target as Node)) { clearTimeout(showT.current); hide(); } };
    document.addEventListener('pointerover', over); document.addEventListener('pointerout', out); document.addEventListener('click', click, true);
    (window as any).__peekTap = (_e: MouseEvent, k: string) => { if (!touch()) return false; show(k, null, true); return true; };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    const scroll = (e: Event) => { if (openKey.current && !sheet && !box.current?.contains(e.target as Node)) hide(); };
    addEventListener('keydown', esc); addEventListener('scroll', scroll, true);
    return () => { document.removeEventListener('pointerover', over); document.removeEventListener('pointerout', out); document.removeEventListener('click', click, true); removeEventListener('keydown', esc); removeEventListener('scroll', scroll, true); (window as any).__peekTap = undefined; };
  }, []);
  useEffect(() => { const f = () => hide(); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);

  // Place after render, using the card's real height: below the link if it fits, otherwise above, never off screen.
  useLayoutEffect(() => {
    if (!key || sheet || !anchor || !box.current) { setPlace(undefined); return; }
    const W = 360, M = 12, G = 10, h = Math.min(box.current.scrollHeight, 560);
    const clampTop = (t: number) => Math.max(M, Math.min(innerHeight - M - h, t));
    // Prefer beside the link so the rows above and below stay reachable; fall back to below / above.
    if (anchor.right + G + W <= innerWidth - M) setPlace({ left: anchor.right + G, top: clampTop(anchor.top - 12), ['--origin' as any]: 'left center' });
    else if (anchor.left - G - W >= M) setPlace({ left: anchor.left - G - W, top: clampTop(anchor.top - 12), ['--origin' as any]: 'right center' });
    else {
      const left = Math.max(M, Math.min(innerWidth - W - M, anchor.left));
      const below = anchor.bottom + 8, above = anchor.top - 8 - h;
      const top = below + h <= innerHeight - M ? below : above >= M ? above : clampTop(below);
      setPlace({ left, top, ['--origin' as any]: top < anchor.top ? 'bottom left' : 'top left' });
    }
  }, [key, anchor, sheet, card, err]);

  if (!key) return null;
  const open = (to: string) => { hide(); go(to); };
  return (
    <>
      {sheet && <div className="panel-back" onClick={hide} style={closing ? { opacity: 0, transition: 'opacity 120ms' } : undefined} />}
      <div ref={box} key={sheet ? 'sheet' : 'pop'} className={`peek ${sheet ? 'sheet-mode' : ''} ${closing ? 'closing' : ''}`} style={sheet ? undefined : place ?? { left: -9999, top: 0 }}
        onPointerEnter={() => { overCard.current = true; clearTimeout(hideT.current); }}
        onPointerLeave={() => { overCard.current = false; if (!sheet) hideT.current = window.setTimeout(hide, 200); }}>
        {err ? <div className="peek-b small mute">{err}</div> : !card ? <div className="peek-skel"><div className="skeleton" /><div className="skeleton" style={{ width: '45%', height: 10 }} /><div className="skeleton" style={{ width: '70%', height: 16 }} /><div className="skeleton" style={{ width: '85%' }} /><div className="skeleton" style={{ width: '60%' }} /></div> : <div className="peek-body" key={card.entity + card.id}>
          <div className="peek-hero" onClick={() => open(card.link)}>
            {card.image ? <div className="imgbox"><img src={card.image} alt="" onLoad={e => e.currentTarget.classList.add('ld')} ref={el => { if (el?.complete) el.classList.add('ld'); }} /></div> : <div className={`peek-avatar ${card.entity}`}>{card.avatar}</div>}
            <div className="peek-hero-t">
              <span className={`pill ${card.status.tone}`}>{card.status.label}</span>
              <div className="peek-title">{card.title}</div>
              <div className="peek-sub">{card.subtitle}</div>
            </div>
          </div>
          <div className="peek-b">
            {card.contact && (card.contact.phone || card.contact.email) && <div className="peek-contact">
              {card.contact.name && <span className="small mute">{card.contact.name}</span>}
              {card.contact.phone && <a className="btn sm ghost" href={`tel:${card.contact.phone}`}>Call {card.contact.phone}</a>}
              {card.contact.email && <a className="btn sm ghost" href={`mailto:${card.contact.email}`} title={card.contact.email}>Email</a>}
            </div>}
            {card.alerts.length > 0 && <div className="peek-alerts">{card.alerts.slice(0, 3).map((a, i) => <div key={i}>{a}</div>)}</div>}
            <dl className="peek-facts">{card.facts.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>
            {card.next.length > 0 && <div className="peek-next"><div className="eyebrow">Next up</div>{card.next.map((n, i) => <div key={i} className={n.link ? 'click' : ''} onClick={() => n.link && open(n.link)}><b>{n.when}</b> {n.what}</div>)}</div>}
            {card.logbook.total > 0 && <div className="peek-log">
              <div className="eyebrow">Logbook · {card.logbook.total} entries</div>
              <div className="peek-cats">{card.logbook.categories.slice(0, 6).map(c => <span key={c.name}>{c.name} <b>{c.n}</b></span>)}</div>
              {card.logbook.latest.slice(0, 3).map((e, i) => <div key={i} className="peek-ev"><span>{new Date(e.at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}</span>{e.title}</div>)}
            </div>}
          </div>
          <div className="peek-f"><button className="btn sm" onClick={() => open(card.link)}>Open {card.entity === 'unit' ? 'truck' : card.entity}</button>{sheet && <button className="btn sm ghost" onClick={hide}>Close</button>}</div>
        </div>}
      </div>
    </>
  );
}
