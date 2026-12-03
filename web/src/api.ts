export interface User { id: string; email: string; name: string; company: string; phone: string; role: string; is_test?: number; kind?: string; username?: string | null }

// "View as": an owner previews the app as another role. The server only honours this for real owners.
export interface ViewAs { role: string; person?: string; customer?: string; label?: string }
export const getViewAs = (): ViewAs | null => { try { return JSON.parse(localStorage.getItem('viewAs') || 'null'); } catch { return null; } };
export const setViewAs = (v: ViewAs | null) => { if (v) localStorage.setItem('viewAs', JSON.stringify(v)); else localStorage.removeItem('viewAs'); location.href = '/'; };
// Market or Team mode. Signed-in people's choice is stored on the server; demo guests share one account, so theirs
// lives in this browser and goes with every request (the server only reads it for guests).
export const getMode = () => localStorage.getItem('mode') === 'team' ? 'team' : '';
function viewHeaders(): Record<string, string> {
  const mode: Record<string, string> = getMode() ? { 'x-mode': 'team' } : {};
  const v = getViewAs(); if (!v) return mode;
  return { ...mode, 'x-view-as': v.role, ...(v.person ? { 'x-view-person': v.person } : {}), ...(v.customer ? { 'x-view-customer': v.customer } : {}) };
}

export async function api<T = any>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const r = await fetch(path, {
    credentials: 'same-origin', ...rest,
    headers: { ...viewHeaders(), ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...(rest.headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((data as any).error ?? `Request failed (${r.status})`); (e as any).status = r.status; (e as any).data = data; throw e; }
  return data as T;
}

/** POST that streams newline-delimited JSON progress events. */
export async function stream(path: string, body: unknown, onEvent: (e: any) => void) {
  const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { ...viewHeaders(), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok || !r.body) { const d = await r.json().catch(() => ({})); throw new Error((d as any).error ?? `Request failed (${r.status})`); }
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onEvent(JSON.parse(line)); }
  }
}

export const fmtInt = (n: number) => (n ?? 0).toLocaleString('en-CA');
export const title = (s: string) => (s ?? '').toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/\bLtd\b/g, 'Ltd').replace(/\bUlc\b/g, 'ULC').replace(/\bInc\b/g, 'Inc');
export const when = (iso: string) => {
  if (!iso) return '';
  const d = new Date(iso.length <= 10 ? iso + 'T12:00' : iso);
  const diff = (Date.now() - d.getTime()) / 86400_000;
  if (diff < 1 && diff > -1) return d.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  if (diff < 7) return d.toLocaleDateString('en-CA', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
};
export const mins = (m: number) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
export const urlB64ToUint8 = (b64: string) => { const p = '='.repeat((4 - b64.length % 4) % 4); const s = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, c => c.charCodeAt(0)); };
