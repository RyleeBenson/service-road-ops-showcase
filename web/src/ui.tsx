import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { User } from './api';

// ---- tiny router (history API) ----
const RouteCtx = createContext<{ path: string; go: (p: string) => void }>({ path: '/', go: () => {} });
export function Router({ children }: { children: ReactNode }) {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => { const f = () => setPath(location.pathname); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);
  const go = (p: string) => { if (p !== location.pathname) history.pushState(null, '', p); setPath(p.split('?')[0]); scrollTo(0, 0); };
  return <RouteCtx.Provider value={{ path, go }}>{children}</RouteCtx.Provider>;
}
export const useRoute = () => useContext(RouteCtx);
export function Link({ to, className, children, onClick }: { to: string; className?: string; children: ReactNode; onClick?: () => void }) {
  const { go } = useRoute();
  // Links to a person, truck, job or customer get a peek card on hover (desktop) or first tap (phone).
  const m = to.match(/^\/(people|fleet|jobs|customers)\/([^/?#]+)/);
  const peek = m ? `${({ people: 'person', fleet: 'unit', jobs: 'job', customers: 'customer' } as Record<string, string>)[m[1]]}:${m[2]}` : undefined;
  return <a href={to} className={className} data-peek={peek} onClick={e => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); if (peek && (window as any).__peekTap?.(e, peek, to)) return; onClick?.(); go(to); }}>{children}</a>;
}

// ---- session ----
export const SessionCtx = createContext<{ user: User | null; vapid: string; setUser: (u: User | null) => void }>({ user: null, vapid: '', setUser: () => {} });
export const useSession = () => useContext(SessionCtx);

// ---- toast ----
let pushToast: (s: string) => void = () => {};
export const toast = (s: string) => pushToast(s);
export function Toaster() {
  const [t, setT] = useState<{ msg: string; n: number; out: boolean } | null>(null);
  useEffect(() => {
    let a = 0, b = 0, n = 0;
    pushToast = s => { clearTimeout(a); clearTimeout(b); n++; setT({ msg: s, n, out: false }); a = window.setTimeout(() => setT(x => x && { ...x, out: true }), 3200); b = window.setTimeout(() => setT(null), 3400); };
  }, []);
  return t ? <div key={t.n} className={`toast ${t.out ? 'out' : ''}`} role="status">{t.msg}</div> : null;
}

// ---- icons (stroke, 24px) ----
const I = (d: ReactNode) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{d}</svg>;
export const Icon = {
  today: I(<><rect x="3.5" y="4.5" width="17" height="16" rx="2" /><path d="M3.5 9.5h17M8 3v3M16 3v3" /></>),
  map: I(<><path d="M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6 9 4Z" /><path d="M9 4v14M15 6v14" /></>),
  ops: I(<><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>),
  ask: I(<><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3Z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" /></>),
  reports: I(<><path d="M6 3.5h9l3.5 3.5v13.5H6z" /><path d="M14.5 3.5V7.5h4M9 12h6M9 15.5h6" /></>),
  settings: I(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z" /></>),
  plug: I(<><path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0V8ZM12 18v4" /></>),
  pin: I(<><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z" /><circle cx="12" cy="10" r="2.5" /></>),
  phone: I(<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />),
  send: I(<path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z" />),
  arrow: I(<path d="M5 12h14M13 6l6 6-6 6" />),
  spark: I(<><path d="M12 4.5c.6 3.7 2.3 5.4 6 6-3.7.6-5.4 2.3-6 6-.6-3.7-2.3-5.4-6-6 3.7-.6 5.4-2.3 6-6Z" /><path d="M18.5 3v3M17 4.5h3" /></>),
  board: I(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M8 4v16" /><path d="M11 12.5h6M11 16h4" /></>),
  truck: I(<><path d="M2.5 16.5V7h11v9.5M13.5 10h4l3 3.5v3h-7" /><circle cx="7" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></>),
  people: I(<><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" /><path d="M16 4.8a3.2 3.2 0 0 1 0 6.4M18 14.4c1.8.8 3 2.6 3 5.6" /></>),
  building: I(<><path d="M4 21V5l8-2v18M12 8l8 2.5V21M2.5 21h19" /><path d="M7.5 8h1M7.5 12h1M7.5 16h1M15.5 13h1M15.5 17h1" /></>),
  jobs: I(<><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2.8h6V4M8.5 10h7M8.5 14h7M8.5 17.5h4" /></>),
  upload: I(<><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" /><path d="M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4" /></>),
  more: I(<><circle cx="5" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="19" cy="12" r="1.4" /></>),
  ticket: I(<><path d="M5 3.5h14v17l-2.3-1.5-2.4 1.5-2.3-1.5-2.3 1.5-2.4-1.5L5 20.5z" /><path d="M8.5 8h7M8.5 11.5h7M8.5 15h4" /></>),
  invoice: I(<><path d="M6 3.5h12v17H6z" /><path d="M9 8h6M9 11.5h6M13 16h2" /><path d="M9 16h1.5" /></>),
  camera: I(<><path d="M4 8h3l1.6-2.5h6.8L17 8h3v11H4z" /><circle cx="12" cy="13.2" r="3.4" /></>),
  chat: I(<><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9.5h8M8 12.5h5" /></>),
  road: I(<><path d="M9 3 5 21M15 3l4 18" /><path d="M12 4v2.5M12 10v3M12 16.5v3" /></>),
  clock: I(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>),
  shield: I(<><path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6L12 3Z" /><path d="m8.8 12 2.2 2.2 4.2-4.4" /></>),
  locate: I(<><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /><circle cx="12" cy="12" r="7" /></>),
};

export function Skeleton({ rows = 4 }: { rows?: number }) {
  const W = [92, 78, 85, 64, 88, 71];
  return <div className="stack" style={{ padding: 16 }} aria-busy="true">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ width: `${W[i % W.length]}%`, animationDelay: `${i * 60}ms` }} />)}</div>;
}
