// The public facility and market tool (docs/TIERS-PLAN.md). Anyone can open /explore: signed out you see counts by
// area; a free account (username and profile) shows facility names and LSDs; Individual ($129 a month) and Team
// show everything. The server decides what comes back; this page only lays out what it was given.
import { useEffect, useRef, useState } from 'react';
import { api, fmtInt, when } from '../api';
import { makeMap, setBase, maplibregl, type Base } from '../map';
import { Link, toast, Toaster, useRoute } from '../ui';
import Dashboards, { Writeup, useEscape } from './Dashboards';

interface Me { plan: 'anonymous' | 'free' | 'individual' | 'team'; mode: string; locked: boolean; company: { id: string; name: string; role: string } | null; entitlements: string[]; platformOwner: boolean; guest: boolean; user: { name: string; username: string | null; company: string; kind: string; profile: any } | null; ai: { used: number; cap: number }; upgrade: { plan: string; label: string } | null; prices: { individual: { cad: number } } }
const PLAN_LABEL: Record<string, string> = { anonymous: 'Not signed in', free: 'Free', individual: 'Individual', team: 'Team' };
const COPPER = '#b8743f';

export default function Explore() {
  const { path, go } = useRoute();
  const [me, setMe] = useState<Me | null>(null);
  const [auth, setAuth] = useState<null | 'signup' | 'signin'>(null);
  const [profile, setProfile] = useState(false);
  const load = () => api<Me>('/api/explore/me').then(setMe).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  const tab = path === '/pricing' ? 'plans' : (path.split('/')[2] || 'map');
  useEffect(() => { document.title = `${{ map: 'Facilities', market: 'Market', dashboard: 'Dashboard', plans: 'Plans', admin: 'Plans admin' }[tab] ?? 'Facilities'} · Service Road`; }, [tab]);
  if (!me) return null;
  const has = (k: string) => me.entitlements.includes(k);
  const signOut = async () => { await api('/api/auth/signout', { method: 'POST' }); location.href = '/explore'; };
  const tabs: [string, string][] = [['map', 'Facilities'], ['market', 'Market'], ...(has('dashboard.market') ? [['dashboard', 'Dashboard'] as [string, string]] : []), ['plans', 'Plans'], ...(me.platformOwner ? [['admin', 'Admin'] as [string, string]] : [])];
  return (
    <div className="ex">
      <header className="ex-top">
        <a className="ex-brand" href="/explore" onClick={e => { e.preventDefault(); go('/explore'); }}><img src="/logo.svg" alt="" /><b>Service Road</b><span>Alberta facilities</span></a>
        <nav className="seg ex-tabs" aria-label="Sections">{tabs.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => go(k === 'map' ? '/explore' : `/explore/${k}`)}>{l}</button>)}</nav>
        <span className="sp" />
        {me.user ? <div className="row ex-acct">
          <span className="pill">{PLAN_LABEL[me.plan]}</span>
          {me.company && <a className="btn ghost sm" href="/">Open {me.company.name}</a>}
          {!me.guest && <button className="btn ghost sm" onClick={() => setProfile(true)}>{me.user.username ?? me.user.name ?? 'Profile'}</button>}
          {!me.guest && <button className="btn ghost sm" onClick={signOut}>Sign out</button>}
        </div> : <div className="row ex-acct"><button className="btn ghost sm" onClick={() => setAuth('signin')}>Sign in</button><button className="btn sm" onClick={() => setAuth('signup')}>Create free account</button></div>}
      </header>
      {me.mode === 'team' && me.company ? <TeamModeNotice me={me} /> :
        tab === 'market' ? <Market me={me} onSignup={() => setAuth('signup')} /> :
        tab === 'dashboard' && has('dashboard.market') ? <main className="ex-main"><Dashboards inExplore /></main> :
        tab === 'plans' || tab === 'dashboard' ? <Plans me={me} onSignup={() => setAuth('signup')} /> :
        tab === 'admin' && me.platformOwner ? <Admin /> :
        <FacilityMap me={me} onSignup={() => setAuth('signup')} onUsed={load} />}
      {auth && <AuthPanel mode={auth} onClose={() => setAuth(null)} onSwitch={setAuth} />}
      {profile && me.user && <ProfilePanel me={me} onClose={() => setProfile(false)} onSaved={() => { setProfile(false); load(); }} />}
      <Toaster />
    </div>
  );
}

function TeamModeNotice({ me }: { me: Me }) {
  return <main className="ex-main"><div className="sheet"><div className="empty"><h2 style={{ marginBottom: 6 }}>You are in Team mode</h2>
    <p>{me.locked ? `${me.company?.name} keeps everyone in Team mode, so the market side is off.` : 'Team mode shows only your own company. Switch to market mode in the app to use the facility explorer.'}</p>
    <a className="btn" href="/">Back to {me.company?.name}</a></div></div></main>;
}

/** The upgrade panel shown where something is locked. */
function Locked({ me, onSignup, what, note }: { me: Me; onSignup: () => void; what: string; note?: string }) {
  const { go } = useRoute();
  return <div className="ex-locked"><b>{what}</b><p className="small mute">{note ?? me.upgrade?.label ?? 'Not included in your plan.'}</p>
    {me.plan === 'anonymous' ? <button className="btn sm" onClick={onSignup}>Create free account</button> : <button className="btn sm" onClick={() => go('/explore/plans')}>See plans</button>}</div>;
}

// ---------- map ----------
function FacilityMap({ me, onSignup, onUsed }: { me: Me; onSignup: () => void; onUsed: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const [base, setB] = useState<Base>('road');
  const [list, setList] = useState<any[]>([]);
  const [hint, setHint] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [q, setQ] = useState('');
  const [lsd, setLsd] = useState(''); const [lsdHit, setLsdHit] = useState<any>(null);
  const pins = me.entitlements.includes('explore.pins'), full = me.entitlements.includes('facility.detail');

  useEffect(() => {
    const map = makeMap(el.current!, 'road', [-115.2, 53.4], pins ? 9 : 7);
    mapRef.current = map;
    // The facility list loads straight away; the map layers come when the map is ready (slow tiles must not block the list).
    const load = async () => {
      const b = map.getBounds();
      try {
        const d = await api(`/api/explore/facilities?bbox=${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}`);
        markers.current.forEach(m => m.remove()); markers.current = [];
        if (d.clusters) {
          setList([]); setHint('Counts by area. Create a free account to see each facility’s name and LSD.');
          for (const c of d.clusters) {
            const div = document.createElement('div'); div.className = 'ex-cluster'; div.textContent = c.n > 999 ? `${Math.round(c.n / 100) / 10}k` : String(c.n);
            div.style.setProperty('--s', `${Math.min(56, 24 + Math.log10(c.n + 1) * 10)}px`); div.setAttribute('aria-label', `${c.n} facilities`);
            div.onclick = () => map.easeTo({ center: [c.lon, c.lat], zoom: map.getZoom() + 1.5, duration: 0 });
            markers.current.push(new maplibregl.Marker({ element: div }).setLngLat([c.lon, c.lat]).addTo(map));
          }
        } else { setList(d.facilities); setHint(d.zoomIn ? 'Zoom in to see facilities, or search.' : ''); }
      } catch (e: any) { setHint(e.message); }
    };
    map.on('moveend', load); load();
    map.on('load', () => {
      map.addSource('fac', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'fac', type: 'circle', source: 'fac', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 4, 13, 8], 'circle-color': '#ffffff', 'circle-stroke-color': ['case', ['get', 'sel'], '#111', COPPER], 'circle-stroke-width': ['case', ['get', 'sel'], 3, 1.6] } });
      map.on('click', 'fac', (e: any) => setSel(e.features[0].properties.id));
      map.on('mouseenter', 'fac', () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', 'fac', () => (map.getCanvas().style.cursor = ''));
      setReady(true);
    });
    return () => map.remove();
  }, []);
  useEffect(() => { const m = mapRef.current; if (m?.isStyleLoaded()) setBase(m, base); }, [base]);
  useEffect(() => {
    const src = mapRef.current?.getSource('fac') as maplibregl.GeoJSONSource | undefined; if (!src) return;
    src.setData({ type: 'FeatureCollection', features: list.map(f => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [f.lon, f.lat] }, properties: { id: f.id, sel: f.id === sel } })) } as any);
  }, [list, sel, ready]);

  async function search(e: React.FormEvent) {
    e.preventDefault(); if (!q.trim()) return;
    if (!pins) { onSignup(); return; }
    try {
      const d = await api(`/api/explore/facilities?q=${encodeURIComponent(q.trim())}`);
      if (!d.facilities.length) { toast(full ? 'No facility matches. Try a name, operator, LSD or facility ID.' : 'No facility matches. Try a name, LSD or facility ID.'); return; }
      setList(d.facilities);
      const b = new maplibregl.LngLatBounds(); d.facilities.forEach((f: any) => b.extend([f.lon, f.lat]));
      mapRef.current?.fitBounds(b, { padding: 60, maxZoom: 13, duration: 0 });
    } catch (x: any) { toast(x.message); }
  }
  async function findLsd(e: React.FormEvent) {
    e.preventDefault(); if (!lsd.trim()) return;
    try { const d = await api(`/api/explore/lsd?q=${encodeURIComponent(lsd.trim())}`); setLsdHit(d); mapRef.current?.flyTo({ center: [d.lon, d.lat], zoom: 14, duration: 0 }); }
    catch (x: any) { toast(x.message); }
  }
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fly = (f: any) => mapRef.current?.flyTo({ center: [f.lon, f.lat], zoom: Math.max(mapRef.current.getZoom(), 12.5), duration: calm() ? 0 : 600 });
  return (
    <div className="fx ex-fx">
      <div className="fx-map">
        <div ref={el} style={{ position: 'absolute', inset: 0 }} />
        <form className="fx-search" onSubmit={search} role="search">
          <input className="input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={full ? 'Search: name, operator, LSD, ID' : 'Search: facility name, LSD, ID'} aria-label="Search facilities" />
          <button className="btn">Find</button>
        </form>
        <div className="fx-ctl"><div className="seg">{(['road', 'hybrid', 'satellite'] as Base[]).map(b => <button key={b} className={base === b ? 'on' : ''} onClick={() => setB(b)}>{b[0].toUpperCase() + b.slice(1)}</button>)}</div></div>
        {hint && <div className="fx-hint">{hint}</div>}
      </div>
      <aside className="fx-side">
        <form className="ex-lsd" onSubmit={findLsd}><label className="tiny mute" htmlFor="lsd">LSD to GPS</label><div className="row"><input id="lsd" className="input sm" style={{ flex: 1 }} value={lsd} onChange={e => setLsd(e.target.value)} placeholder="10-09-053-13W5" /><button className="btn sm">Go</button></div>
          {lsdHit && <div className="small">{lsdHit.lsd}: {lsdHit.lat}, {lsdHit.lon} · <a href={lsdHit.directions} target="_blank" rel="noopener noreferrer">Directions</a></div>}</form>
        {!pins ? <Locked me={me} onSignup={onSignup} what="Facility names and LSDs" /> : (
          <div className="fx-list">
            {list.slice(0, 60).map(f => (
              <button key={f.id} className={`fx-card ex-card ${sel === f.id ? 'on' : ''}`} onClick={() => { setSel(f.id); fly(f); }}>
                <div className="fx-card-b"><b>{f.name}</b>{full && <span>{f.operator_name}</span>}<span className="tiny mute">{full ? `${f.subtype || f.type || ''} · ` : ''}{f.lsd}</span></div>
              </button>))}
            {!list.length && <p className="mute small" style={{ padding: 8 }}>Move the map or search to see facilities.</p>}
            {!full && list.length > 0 && <Locked me={me} onSignup={onSignup} what="Operator, status and what's nearby" note={`Comes with Individual ($${me.prices.individual.cad} a month).`} />}
          </div>)}
        {sel && <FacilityPanel id={sel} me={me} onClose={() => setSel(null)} onSignup={onSignup} onUsed={onUsed} />}
      </aside>
    </div>
  );
}

function FacilityPanel({ id, me, onClose, onSignup, onUsed }: { id: string; me: Me; onClose: () => void; onSignup: () => void; onUsed: () => void }) {
  const [d, setD] = useState<any>(null); const [busy, setBusy] = useState(false);
  useEscape(onClose);
  useEffect(() => { setD(null); api(`/api/explore/facility/${encodeURIComponent(id)}`).then(setD).catch(e => { toast(e.message); onClose(); }); }, [id]);
  if (!d) return <div className="fx-sheet"><p className="mute small" style={{ padding: 20 }}>Loading</p></div>;
  const f = d.facility;
  async function summarize() { setBusy(true); try { const s = await api(`/api/explore/facility/${encodeURIComponent(id)}/summary`, { method: 'POST' }); setD({ ...d, summary: s }); onUsed(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }
  return (
    <div className="fx-sheet" role="dialog" aria-label={f.name}>
      {d.locked ? null : <div className="fx-hero"><img src={`/api/sat?lat=${f.lat}&lon=${f.lon}&z=17`} alt={`Satellite view of ${f.name}`} /></div>}
      <div className="fx-body">
        <div className="row"><span className="sp" /><button className="x" onClick={onClose} aria-label="Close">×</button></div>
        {!d.locked && <div className="row wrap" style={{ gap: 6 }}><span className={`pill ${/^active/i.test(f.status ?? '') ? 'green' : ''}`}>{f.status}</span><span className="pill">{f.subtype || f.type}</span></div>}
        <h2>{f.name}</h2>
        <p className="mute" style={{ margin: 0 }}>{d.locked ? `LSD ${f.lsd}` : `${f.operator_name} · ${f.lsd}`}</p>
        <div className="fx-actions"><a className="btn" href={`https://www.google.com/maps/dir/?api=1&destination=${f.lat},${f.lon}`} target="_blank" rel="noopener noreferrer">Directions</a>
          {!d.locked && me.entitlements.includes('ai.summary') && <button className="btn ghost" disabled={busy || me.guest} onClick={summarize}>{busy ? 'Writing' : 'AI summary'}</button>}</div>
        {d.locked ? <><div className="ex-lockedlist"><div className="eyebrow">Included with Individual</div><ul className="small">{d.locked.map((x: string) => <li key={x}>{x[0].toUpperCase() + x.slice(1)}</li>)}</ul></div><Locked me={me} onSignup={onSignup} what="See the whole facility" /></> : <>
          {d.summary && <Writeup x={d.summary} />}
          {me.guest && <p className="tiny mute">AI summaries are off in the demo.</p>}
          {!me.guest && me.entitlements.includes('ai.summary') && <p className="tiny faint">{me.ai.used} of {me.ai.cap} AI summaries used this month.</p>}
          <section><h3 className="ex-h">Drilling within 15 km</h3>
            {d.drilling.spuds.length + d.drilling.licences.length === 0 ? <p className="small mute">None in the latest AER reports.</p> : <ul className="dash-list">
              {d.drilling.spuds.map((s: any) => <li key={s.uwi + s.activity_at}><b>{s.well_name}</b><span className="tiny mute">Spudded {String(s.activity_at).slice(0, 10)} · {s.licensee} · {s.contractor} rig {s.rig} · {s.km} km</span></li>)}
              {d.drilling.licences.map((l: any) => <li key={l.licence}><b>{l.well_name}</b><span className="tiny mute">Licensed {l.issued_date} · {l.licensee} · {l.km} km</span></li>)}</ul>}</section>
          <section><h3 className="ex-h">Nearby facilities</h3><ul className="dash-list">{d.nearby.map((n: any) => <li key={n.id}><b>{n.name}</b><span className="tiny mute">{n.operator_name} · {n.type} · {n.km} km</span></li>)}</ul></section>
          <p className="tiny faint">{d.source}</p></>}
      </div>
    </div>
  );
}

// ---------- market ----------
function Market({ me, onSignup }: { me: Me; onSignup: () => void }) {
  const [d, setD] = useState<any>(null); const [days, setDays] = useState(30);
  const [news, setNews] = useState<any>(null);
  useEffect(() => { api(`/api/explore/market?days=${days}`).then(setD).catch(e => toast(e.message)); }, [days]);
  useEffect(() => { if (me.entitlements.includes('news')) api('/api/explore/news').then(setNews).catch(() => {}); }, []);
  if (!d) return <main className="ex-main"><div className="sheet"><div className="empty">Loading</div></div></main>;
  const t = d.totals;
  return <main className="ex-main stack">
    <div className="head"><div><h1>Alberta activity</h1><p>From AER licence and spud reports and the Petrinex facility list{t.updated ? `, updated ${when(t.updated)}` : ''}</p></div></div>
    <div className="grid g4">{[['Facilities', t.facilities], ['Well licences, 7 days', t.licences7], ['Wells spudded, 7 days', t.spuds7], ['Rigs working, 7 days', t.rigs7]].map(([k, v]) => <div key={k as string} className="sheet stat"><div className="eyebrow">{k}</div><div className="v">{fmtInt(v as number)}</div></div>)}</div>
    {d.operators ? <div className="sheet"><div className="sheet-h"><h2>Busiest operators</h2><div className="seg">{[7, 30, 90].map(n => <button key={n} className={days === n ? 'on' : ''} onClick={() => setDays(n)}>{n} days</button>)}</div></div>
      <div className="scroll-x"><table className="log"><thead><tr><th>Operator</th><th className="n">Licences</th><th className="n">Spuds</th><th className="n">Rigs</th><th>Last spud</th></tr></thead><tbody>{d.operators.map((o: any) => <tr key={o.operator}><td>{o.operator}</td><td className="n">{o.licences}</td><td className="n">{o.spuds}</td><td className="n">{o.rigs}</td><td className="small mute">{String(o.last ?? '').slice(0, 10)}</td></tr>)}</tbody></table></div></div>
      : <div className="sheet"><Locked me={me} onSignup={onSignup} what="Who's drilling, where, and with which rigs" note={`Operator rankings and industry headlines come with Individual ($${me.prices.individual.cad} a month).${me.plan === 'anonymous' ? ' Start with a free account.' : ''}`} /></div>}
    {me.entitlements.includes('news') ? <div className="sheet"><div className="sheet-h"><h2>Industry headlines</h2></div>{!news ? <div className="empty">Loading</div> : !news.news.length ? <div className="empty">No headlines yet.</div> : <ul className="dash-list">{news.news.slice(0, 12).map((n: any) => <li key={n.id}><a href={n.link} target="_blank" rel="noopener noreferrer">{n.title}</a><span className="tiny mute">{n.source} · {String(n.published_at).slice(0, 10)}</span></li>)}</ul>}</div> : null}
  </main>;
}

// ---------- plans ----------
function Plans({ me, onSignup }: { me: Me; onSignup: () => void }) {
  const [ask, setAsk] = useState<null | 'individual' | 'team'>(null);
  const cards = [
    { plan: 'anonymous', name: 'Look around', price: 'No account', items: ['Facility counts by area on the map', 'Weekly drilling and licence totals', 'LSD to GPS, 10 a day'] },
    { plan: 'free', name: 'Free', price: '$0', items: ['Every facility’s name and LSD on the map', 'Search by name, LSD or ID', 'Username and profile'] },
    { plan: 'individual', name: 'Individual', price: `$${me.prices.individual.cad} a month`, items: ['Operator, status and type for every facility', 'Drilling and licences within 15 km', 'Busiest operators, industry headlines', 'AI summaries and write-ups with sources (50 a month)', 'One market dashboard'] },
    { plan: 'team', name: 'Team', price: 'Priced for your company', items: ['Everything in Individual for your office and sales', 'Dashboards you build: facilities, news, share prices, reports, write-ups', 'Team mode: every truck and every person in your company', 'Runs on Service Road Ops: dispatch, tickets, safety, time'] },
  ];
  return <main className="ex-main stack">
    <div className="head"><div><h1>Plans</h1><p>Prices in Canadian dollars, before GST. Nothing is charged on this page: Service Road sets up paid plans with you directly.</p></div></div>
    <div className="ex-plans">{cards.map(c => <div key={c.plan} className={`sheet ex-plan ${me.plan === c.plan ? 'cur' : ''}`}>
      <div className="eyebrow">{c.name}{me.plan === c.plan ? ' · your plan' : ''}</div><div className="ex-price">{c.price}</div>
      <ul className="small">{c.items.map(i => <li key={i}>{i}</li>)}</ul>
      {c.plan === 'free' && me.plan === 'anonymous' && <button className="btn block" onClick={onSignup}>Create free account</button>}
      {c.plan === 'individual' && (me.plan === 'free' || me.plan === 'anonymous') && <button className="btn block" onClick={() => me.plan === 'anonymous' ? onSignup() : setAsk('individual')}>Start Individual</button>}
      {c.plan === 'team' && me.plan !== 'team' && <button className="btn ghost block" onClick={() => me.plan === 'anonymous' ? onSignup() : setAsk('team')}>Talk to us</button>}
    </div>)}</div>
    {ask && <RequestPanel plan={ask} me={me} onClose={() => setAsk(null)} />}
  </main>;
}

function RequestPanel({ plan, me, onClose }: { plan: 'individual' | 'team'; me: Me; onClose: () => void }) {
  useEscape(onClose);
  const [f, setF] = useState({ name: me.user?.name ?? '', company: me.user?.company ?? '', phone: '', message: '' }); const [done, setDone] = useState(''); const [busy, setBusy] = useState(false);
  async function send(e: React.FormEvent) { e.preventDefault(); setBusy(true); try { const r = await api('/api/explore/request', { method: 'POST', json: { plan, ...f } }); setDone(r.message); } catch (x: any) { toast(x.message); } finally { setBusy(false); } }
  return <><div className="panel-back" onClick={onClose} /><form className="panel" role="dialog" aria-modal="true" aria-label={plan === 'team' ? 'Talk to us about Teams' : 'Start Individual'} onSubmit={send}>
    <div className="panel-h"><h2>{plan === 'team' ? 'Talk to us about Teams' : `Start Individual, $${me.prices.individual.cad} a month`}</h2><button type="button" className="x" aria-label="Close" onClick={onClose}>×</button></div>
    <div className="panel-b">{done ? <p>{done}</p> : <>
      <p className="small mute" style={{ margin: 0 }}>Service Road gets back to you to set it up. No card is collected here.</p>
      <div className="field"><label htmlFor="rq-n">Your name</label><input id="rq-n" className="input" required maxLength={80} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></div>
      <div className="field"><label htmlFor="rq-c">Company</label><input id="rq-c" className="input" maxLength={80} value={f.company} onChange={e => setF({ ...f, company: e.target.value })} /></div>
      <div className="field"><label htmlFor="rq-p">Phone (optional)</label><input id="rq-p" className="input" type="tel" maxLength={30} value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></div>
      <div className="field"><label htmlFor="rq-m">{plan === 'team' ? 'How many trucks and people, and what you want to see' : 'What you’ll use it for (optional)'}</label><textarea id="rq-m" className="input" style={{ height: 90, padding: 10 }} maxLength={1000} value={f.message} onChange={e => setF({ ...f, message: e.target.value })} /></div></>}</div>
    <div className="panel-f"><span className="sp" />{done ? <button type="button" className="btn" onClick={onClose}>Done</button> : <><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy}>{busy ? 'Sending' : 'Send'}</button></>}</div>
  </form></>;
}

// ---------- sign up / sign in, profile ----------
function AuthPanel({ mode, onClose, onSwitch }: { mode: 'signup' | 'signin'; onClose: () => void; onSwitch: (m: 'signup' | 'signin') => void }) {
  useEscape(onClose);
  const [step, setStep] = useState<'form' | 'code'>('form');
  const [f, setF] = useState({ email: '', username: '', name: '', company: '', code: '' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  async function sendCode(e: React.FormEvent) { e.preventDefault(); setBusy(true); setErr(''); try { await api('/api/auth/code', { method: 'POST', json: { email: f.email } }); setStep('code'); } catch (x: any) { setErr(x.message); } finally { setBusy(false); } }
  async function verify(e: React.FormEvent) { e.preventDefault(); setBusy(true); setErr(''); try { await api('/api/auth/verify', { method: 'POST', json: { ...f, kind: mode === 'signup' ? 'public' : undefined } }); location.href = '/explore'; } catch (x: any) { setErr(x.message); if (/username/i.test(x.message)) setStep('form'); } finally { setBusy(false); } }
  return <><div className="panel-back" onClick={onClose} /><div className="panel" role="dialog" aria-modal="true" aria-label={mode === 'signup' ? 'Create a free account' : 'Sign in'}>
    <div className="panel-h"><h2>{mode === 'signup' ? 'Create a free account' : 'Sign in'}</h2><button className="x" aria-label="Close" onClick={onClose}>×</button></div>
    {step === 'form' ? <form className="panel-b" onSubmit={sendCode}>
      <p className="small mute" style={{ margin: 0 }}>No password. We email you a 6-digit code.</p>
      <div className="field"><label htmlFor="au-e">Email</label><input id="au-e" className="input" type="email" autoComplete="email" required value={f.email} onChange={set('email')} autoFocus /></div>
      {mode === 'signup' && <>
        <div className="field"><label htmlFor="au-u">Username</label><input id="au-u" className="input" required minLength={3} maxLength={24} pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{2,23}" autoComplete="username" value={f.username} onChange={set('username')} /><span className="tiny faint">3 to 24 letters, numbers, dots, dashes or underscores.</span></div>
        <div className="field"><label htmlFor="au-n">Your name</label><input id="au-n" className="input" autoComplete="name" maxLength={80} value={f.name} onChange={set('name')} /></div>
        <div className="field"><label htmlFor="au-c">Company (optional)</label><input id="au-c" className="input" autoComplete="organization" maxLength={80} value={f.company} onChange={set('company')} /></div></>}
      {err && <div className="err">{err}</div>}
      <button className="btn block" disabled={busy}>{busy ? 'Sending' : 'Email me a code'}</button>
      <button type="button" className="linkbtn small" onClick={() => onSwitch(mode === 'signup' ? 'signin' : 'signup')}>{mode === 'signup' ? 'Already have an account? Sign in' : 'New here? Create a free account'}</button>
    </form> : <form className="panel-b" onSubmit={verify}>
      <p className="small" style={{ margin: 0 }}>We sent a code to <b>{f.email}</b>. It's good for 10 minutes.</p>
      <input className="input code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" required aria-label="6-digit code" value={f.code} onChange={e => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} autoFocus />
      {err && <div className="err">{err}</div>}
      <button className="btn block" disabled={busy || f.code.length !== 6}>{busy ? 'Checking' : mode === 'signup' ? 'Create account' : 'Sign in'}</button>
      <button type="button" className="btn ghost block" onClick={() => { setStep('form'); setF({ ...f, code: '' }); }}>Use a different email</button>
    </form>}
  </div></>;
}

function ProfilePanel({ me, onClose, onSaved }: { me: Me; onClose: () => void; onSaved: () => void }) {
  useEscape(onClose);
  const u = me.user!;
  const [f, setF] = useState({ username: u.username ?? '', name: u.name ?? '', company: u.company ?? '', trade: u.profile?.trade ?? '', area: u.profile?.area ?? '', about: u.profile?.about ?? '' }); const [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  async function save(e: React.FormEvent) { e.preventDefault(); setErr(''); try { await api('/api/explore/profile', { method: 'POST', json: f }); toast('Profile saved.'); onSaved(); } catch (x: any) { setErr(x.message); } }
  return <><div className="panel-back" onClick={onClose} /><form className="panel" role="dialog" aria-modal="true" aria-label="Your profile" onSubmit={save}>
    <div className="panel-h"><h2>Your profile</h2><button type="button" className="x" aria-label="Close" onClick={onClose}>×</button></div>
    <div className="panel-b">
      <div className="row"><span className="pill">{PLAN_LABEL[me.plan]}</span>{me.plan === 'free' && <Link to="/explore/plans" className="small" onClick={onClose}>See plans</Link>}</div>
      <div className="field"><label htmlFor="pf-u">Username</label><input id="pf-u" className="input" maxLength={24} value={f.username} onChange={set('username')} /></div>
      <div className="field"><label htmlFor="pf-n">Name</label><input id="pf-n" className="input" maxLength={80} value={f.name} onChange={set('name')} /></div>
      <div className="field"><label htmlFor="pf-c">Company</label><input id="pf-c" className="input" maxLength={80} value={f.company} onChange={set('company')} /></div>
      <div className="field"><label htmlFor="pf-t">What you do</label><input id="pf-t" className="input" maxLength={60} placeholder="Vac truck owner, landman, sales rep" value={f.trade} onChange={set('trade')} /></div>
      <div className="field"><label htmlFor="pf-a">Area you work</label><input id="pf-a" className="input" maxLength={60} placeholder="Drayton Valley, Peace Country" value={f.area} onChange={set('area')} /></div>
      <div className="field"><label htmlFor="pf-b">About (optional)</label><textarea id="pf-b" className="input" style={{ height: 80, padding: 10 }} maxLength={280} value={f.about} onChange={set('about')} /></div>
      {err && <div className="err">{err}</div>}
    </div>
    <div className="panel-f"><span className="sp" /><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn">Save</button></div>
  </form></>;
}

// ---------- admin (Service Road only): requests and plan grants ----------
function Admin() {
  const [d, setD] = useState<any>(null); const [g, setG] = useState({ who: '', period_end: '', note: '' });
  const load = () => api('/api/explore/admin').then(setD).catch(e => toast(e.message));
  useEffect(() => { load(); }, []);
  async function grant(who: string, request_id?: string) { try { await api('/api/explore/admin/grant', { method: 'POST', json: { who, plan: 'individual', period_end: g.period_end || undefined, note: g.note, request_id } }); toast(`Individual granted to ${who}.`); setG({ who: '', period_end: '', note: '' }); load(); } catch (e: any) { toast(e.message); } }
  async function post(path: string, msg: string) { try { await api(path, { method: 'POST' }); toast(msg); load(); } catch (e: any) { toast(e.message); } }
  if (!d) return <main className="ex-main"><div className="sheet"><div className="empty">Loading</div></div></main>;
  return <main className="ex-main stack">
    <div className="head"><div><h1>Plans admin</h1><p>Grant Individual by hand until billing is connected. Accounts: {Object.entries(d.accounts).map(([k, v]) => `${v} ${k === 'public' ? 'explorer' : 'company'}`).join(', ')}.</p></div></div>
    <form className="sheet sheet-b row wrap" onSubmit={e => { e.preventDefault(); grant(g.who.trim()); }}>
      <input className="input sm" style={{ flex: 2, minWidth: 180 }} aria-label="Username or email" placeholder="Username or email" required value={g.who} onChange={e => setG({ ...g, who: e.target.value })} />
      <input className="input sm" type="date" aria-label="Paid until (optional)" value={g.period_end} onChange={e => setG({ ...g, period_end: e.target.value })} />
      <input className="input sm" style={{ flex: 1, minWidth: 120 }} aria-label="Note" placeholder="Note" value={g.note} onChange={e => setG({ ...g, note: e.target.value })} />
      <button className="btn sm">Grant Individual</button></form>
    <div className="sheet"><div className="sheet-h"><h2>Requests</h2></div>{!d.requests.length ? <div className="empty">No requests yet.</div> : <div className="scroll-x"><table className="log"><thead><tr><th>When</th><th>Who</th><th>Plan</th><th>Message</th><th /></tr></thead><tbody>
      {d.requests.map((r: any) => <tr key={r.id}><td className="small">{when(r.created_at)}</td><td className="small"><b>{r.name}</b><div className="tiny mute">{r.email ?? r.username ?? ''} · {r.company}{r.phone ? ` · ${r.phone}` : ''}</div></td><td><span className="pill">{r.plan === 'team' ? 'company' : r.plan}</span>{r.plan === 'team' && r.timezone ? <div className="tiny mute">{r.timezone.replace('America/', '').replace('_', ' ')}</div> : null}</td><td className="small">{r.message}</td>
        <td>{r.status === 'open' ? <div className="row">{r.plan === 'individual' && <button className="btn sm" onClick={() => grant(r.username ?? r.email, r.id)}>Grant</button>}{r.plan === 'team' && <button className="btn sm" onClick={() => { if (confirm(`Create ${r.company} and make ${r.email ?? r.name} its owner?`)) post(`/api/explore/admin/approve/${r.id}`, `${r.company} is set up. ${r.email ?? 'They'} can sign in now.`); }}>Approve company</button>}<button className="btn ghost sm" onClick={() => { if (confirm(r.plan === 'team' ? `Decline ${r.company}? They get a short email.` : 'Decline this request?')) post(`/api/explore/admin/decline/${r.id}`, 'Declined.'); }}>Decline</button></div> : <span className="small mute">{r.status === 'granted' && r.plan === 'team' ? `approved${r.company_id ? ` · ${r.company_id}` : ''}` : r.status}</span>}</td></tr>)}</tbody></table></div>}</div>
    <div className="sheet"><div className="sheet-h"><h2>Plans</h2></div>{!d.subscriptions.length ? <div className="empty">No plans granted yet. Companies in Ops are Teams by default.</div> : <div className="scroll-x"><table className="log"><thead><tr><th>Who</th><th>Plan</th><th>Status</th><th>Until</th><th>Granted by</th><th /></tr></thead><tbody>
      {d.subscriptions.map((s: any) => <tr key={s.id}><td className="small">{s.company_name ?? s.username ?? s.email}</td><td>{s.plan}</td><td><span className={`pill ${s.status === 'active' ? 'green' : ''}`}>{s.status}</span></td><td className="small">{s.period_end ?? 'Open'}</td><td className="small mute">{s.granted_by} · {s.source}</td><td>{s.status === 'active' && <button className="btn ghost sm" onClick={() => post(`/api/explore/admin/end/${s.id}`, 'Plan ended.')}>End</button>}</td></tr>)}</tbody></table></div>}</div>
  </main>;
}
