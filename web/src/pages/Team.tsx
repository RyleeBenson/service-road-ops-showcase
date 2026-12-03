// The shared space: team channels with threads, photos and @mentions, and comment threads on every record.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Link, useRoute, toast, Skeleton } from '../ui';
import { useMeta } from '../ops';

const ROLE_LABEL: Record<string, string> = { owner: 'Owner', dispatcher: 'Dispatch', office: 'Office', field: 'Field crew', sales: 'Sales', customer: 'Customer' };
const ago = (iso: string) => { const m = (Date.now() - Date.parse(iso)) / 60000; return m < 1 ? 'now' : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${Math.round(m / 60)} h` : new Date(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }); };
const initials = (n: string) => n.split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase();
function shrink(file: File): Promise<string> {
  return new Promise((res, rej) => { const img = new Image(); const url = URL.createObjectURL(file); img.onload = () => { const k = Math.min(1, 1400 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k; c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.7)); }; img.onerror = rej; img.src = url; });
}
/** Body text with @mentions highlighted and record links ("J-24202", "V-105", "FT-10012") made clickable. */
function Body({ text }: { text: string }) {
  const { go } = useRoute();
  const parts = text.split(/(@[A-Z][a-z]+(?: [A-Z][a-z]+)?|\bFT-\d{5}\b|\bJ-\d{5}\b|\bINV-\d{4}\b)/g);
  return <>{parts.map((p, i) => p.startsWith('@') ? <b key={i} className="mention">{p}</b> : /^(FT|J|INV)-\d+$/.test(p) ? <a key={i} href="#" onClick={e => { e.preventDefault(); go(p.startsWith('FT') ? `/tickets/${p}` : p.startsWith('J') ? `/jobs/${p}` : `/invoices/${p}`); }}>{p}</a> : <span key={i}>{p}</span>)}</>;
}

function Composer({ onSend, placeholder, members, children }: { onSend: (body: string, photo: string) => Promise<boolean>; placeholder: string; members: string[]; children?: React.ReactNode }) {
  const [body, setBody] = useState(''); const [photo, setPhoto] = useState(''); const [busy, setBusy] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const at = /@([A-Za-z]*)$/.exec(body.slice(0, ta.current?.selectionStart ?? body.length));
  const sugg = at ? members.filter(m => m.toLowerCase().startsWith(at[1].toLowerCase())).slice(0, 5) : [];
  async function send() { if (!body.trim() && !photo) return; setBusy(true); if (await onSend(body.trim(), photo)) { setBody(''); setPhoto(''); } setBusy(false); }
  return (
    <div className="composer">
      {sugg.length > 0 && <div className="mention-list">{sugg.map(m => <button key={m} onMouseDown={e => { e.preventDefault(); setBody(body.replace(/@([A-Za-z]*)$/, `@${m} `)); ta.current?.focus(); }}>{m}</button>)}</div>}
      {photo && <div className="cap-file" style={{ margin: '0 0 8px' }}><img src={photo} alt="" /><button className="x" onClick={() => setPhoto('')}>×</button></div>}
      <textarea ref={ta} className="input" rows={2} value={body} placeholder={placeholder} onChange={e => setBody(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !sugg.length && !matchMedia('(max-width: 860px)').matches) { e.preventDefault(); send(); } }} />
      <div className="row"><label className="btn ghost sm" title="Add a photo">Photo<input type="file" accept="image/*" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) setPhoto(await shrink(f)); e.target.value = ''; }} /></label>{children}<span className="sp" /><span className="tiny mute hide-m">Enter to send · @ to mention</span><button className="btn sm" disabled={busy || (!body.trim() && !photo)} onClick={send}>{busy ? '…' : 'Send'}</button></div>
    </div>
  );
}

function Post({ p, onThread, onDelete, me }: { p: any; onThread?: () => void; onDelete?: () => void; me: string }) {
  return (
    <div className="post">
      <div className={`avatar r-${p.author_role}`}>{initials(p.author)}</div>
      <div className="post-b">
        <div className="row" style={{ gap: 6 }}><b className="small">{p.author}</b><span className="tiny mute">{ROLE_LABEL[p.author_role] ?? ''} · {ago(p.created_at)}</span>{(p.user_id === me) && onDelete && <button className="linkbtn tiny" onClick={onDelete}>Remove</button>}</div>
        {p.body && <div className="post-t"><Body text={p.body} /></div>}
        {p.photo && <a href={p.photo} target="_blank" rel="noreferrer"><img className="post-img" src={p.photo} alt="" loading="lazy" /></a>}
        {p.link && <PostLink link={p.link} />}
        {onThread && <button className="linkbtn small" onClick={onThread}>{p.replies ? `${p.replies} repl${p.replies > 1 ? 'ies' : 'y'} · last ${ago(p.last_reply)}` : 'Reply'}</button>}
      </div>
    </div>
  );
}
function PostLink({ link }: { link: string }) { const [k, id] = link.split(':'); const to = k === 'job' ? `/jobs/${id}` : k === 'unit' ? `/fleet/${id}` : k === 'ticket' ? `/tickets/${id}` : ''; return to ? <Link to={to} className="pill" >{k === 'job' ? 'Job' : k === 'unit' ? 'Truck' : 'Ticket'} →</Link> : null; }

export default function Team({ channel }: { channel?: string }) {
  const { meta } = useMeta(); const { go } = useRoute();
  const [chs, setChs] = useState<any>(null); const [d, setD] = useState<any>(null); const [thread, setThread] = useState<any>(null);
  const [members, setMembers] = useState<string[]>([]); const [adding, setAdding] = useState<any>(null);
  const end = useRef<HTMLDivElement>(null);
  const cur = channel ?? chs?.channels[0]?.id;
  const loadChs = () => api('/api/ops/space/channels').then(setChs).catch(e => toast(e.message));
  const load = () => cur && api(`/api/ops/space/channels/${cur}/posts`).then(x => { setD(x); setTimeout(() => end.current?.scrollIntoView({ block: 'end' }), 30); loadChs(); }).catch(e => toast(e.message));
  const loadThread = (id: string) => api(`/api/ops/space/posts/${id}/thread`).then(setThread).catch(e => toast(e.message));
  useEffect(() => { loadChs(); api('/api/ops/space/members').then(x => setMembers(x.members.map((m: any) => m.name))).catch(() => {}); }, []);
  useEffect(() => { setD(null); setThread(null); load(); const q = new URLSearchParams(location.search).get('thread'); if (q) loadThread(q); }, [cur]);
  useEffect(() => { const iv = setInterval(() => { if (document.visibilityState === 'visible') { load(); if (thread) loadThread(thread.post.id); } }, 15000); return () => clearInterval(iv); }, [cur, thread?.post.id]);
  if (!meta) return null;
  const ch = chs?.channels.find((c: any) => c.id === cur);
  const post = async (body: string, photo: string, parent_id?: string) => { try { const r = await api(`/api/ops/space/channels/${cur}/posts`, { method: 'POST', json: { body, photo, parent_id } }); if (r.told?.length) toast(`Told ${r.told.join(', ')}.`); parent_id ? loadThread(parent_id) : null; load(); return true; } catch (e: any) { toast(e.message); return false; } };
  const del = async (id: string) => { if (!confirm('Remove this post?')) return; await api(`/api/ops/space/posts/${id}`, { method: 'DELETE' }); setThread(null); load(); };
  return (
    <div className="team">
      <aside className={`team-side ${channel ? 'hide-m' : ''}`}>
        <div className="row" style={{ padding: '4px 4px 10px' }}><h1 style={{ fontSize: 20 }}>Team</h1><span className="sp" />{chs?.can_manage && <button className="btn ghost sm" onClick={() => setAdding({ name: '', description: '', roles: ['owner', 'dispatcher', 'office', 'field'] })}>+ Channel</button>}</div>
        {!chs ? <Skeleton rows={6} /> : chs.channels.map((c: any) => <button key={c.id} className={`ch ${c.id === cur ? 'on' : ''}`} onClick={() => go(`/team/${c.id}`)}><span className="ch-n"># {c.name}</span>{c.unread > 0 && <span className="ch-u">{c.unread}</span>}<span className="ch-l tiny mute">{c.last ? `${c.last.author.split(' ')[0]}: ${c.last.body}` : c.description}</span></button>)}
      </aside>
      <section className={`team-main ${!channel ? 'hide-m' : ''}`}>
        {ch && <div className="team-h"><button className="linkbtn show-m" onClick={() => go('/team')}>‹ Channels</button><div><b># {ch.name}</b><div className="tiny mute">{ch.description} · seen by {ch.roles.map((r: string) => ROLE_LABEL[r]).join(', ')}</div></div><span className="sp" />{chs?.can_manage && <button className="btn ghost sm" onClick={() => setAdding({ ...ch })}>Edit</button>}</div>}
        <div className="team-posts">{!d ? <Skeleton rows={6} /> : d.posts.length === 0 ? <div className="empty small">No posts yet. Say something.</div> : d.posts.map((p: any) => <Post key={p.id} p={p} me={d.me} onThread={() => loadThread(p.id)} onDelete={() => del(p.id)} />)}<div ref={end} /></div>
        {ch && <Composer members={members} placeholder={ch.name === 'announcements' && !['owner', 'office'].includes(meta.role) ? 'Only the owner and office post here. Reply in a thread.' : `Message #${ch.name}`} onSend={(b, ph) => post(b, ph)} />}
      </section>
      {thread && <>
        <div className="panel-back" onClick={() => setThread(null)} />
        <div className="panel" role="dialog" aria-label="Thread">
          <div className="panel-h"><div><div className="eyebrow">Thread in # {ch?.name}</div><h2>{thread.replies.length} repl{thread.replies.length === 1 ? 'y' : 'ies'}</h2></div><button className="x" onClick={() => setThread(null)}>×</button></div>
          <div className="panel-b"><Post p={thread.post} me={d?.me} onDelete={() => del(thread.post.id)} /><div className="thread-r">{thread.replies.map((p: any) => <Post key={p.id} p={p} me={d?.me} onDelete={() => del(p.id)} />)}</div></div>
          <div className="panel-f" style={{ display: 'block' }}><Composer members={members} placeholder="Reply…" onSend={(b, ph) => post(b, ph, thread.post.id)} /></div>
        </div>
      </>}
      {adding && <>
        <div className="panel-back" onClick={() => setAdding(null)} />
        <div className="panel" role="dialog" aria-label="Channel">
          <div className="panel-h"><div><div className="eyebrow">Channel</div><h2>{adding.id ? `# ${adding.name}` : 'New channel'}</h2></div><button className="x" onClick={() => setAdding(null)}>×</button></div>
          <div className="panel-b">
            <div className="field"><label>Name</label><input className="input" value={adding.name} onChange={e => setAdding({ ...adding, name: e.target.value })} placeholder="e.g. north-yard" /></div>
            <div className="field"><label>What it’s for</label><input className="input" value={adding.description} onChange={e => setAdding({ ...adding, description: e.target.value })} /></div>
            <div className="field"><label>Who can see and post</label>{['dispatcher', 'office', 'field', 'sales'].map(r => <label key={r} className="row small" style={{ gap: 8 }}><input type="checkbox" checked={adding.roles.includes(r)} onChange={e => setAdding({ ...adding, roles: e.target.checked ? [...adding.roles, r] : adding.roles.filter((x: string) => x !== r) })} />{ROLE_LABEL[r]}</label>)}<div className="tiny mute">The owner always sees every channel.</div></div>
          </div>
          <div className="panel-f"><span className="sp" /><button className="btn ghost" onClick={() => setAdding(null)}>Cancel</button><button className="btn" onClick={async () => { try { const r = await api('/api/ops/space/channels', { method: 'POST', json: adding }); setAdding(null); loadChs(); go(`/team/${r.id}`); } catch (e: any) { toast(e.message); } }}>Save</button></div>
        </div>
      </>}
    </div>
  );
}

/** Comment thread for one record. Each comment chooses who can read it; "Customer" shows it in their portal. */
export function Comments({ entity, id, title = 'Comments' }: { entity: string; id: string; title?: string }) {
  const { meta } = useMeta();
  const [d, setD] = useState<any>(null); const [members, setMembers] = useState<string[]>([]);
  const customer = meta?.role === 'customer';
  const base = customer ? '/api/ops/portal/comments' : '/api/ops/comments';
  const [vis, setVis] = useState<string[]>(['dispatcher', 'office', 'field', 'sales']);
  const load = () => api(`${base}/${entity}/${id}`).then(setD).catch(() => setD({ comments: [], customerCan: false }));
  useEffect(() => { load(); if (!customer) api('/api/ops/space/members').then(x => setMembers(x.members.map((m: any) => m.name))).catch(() => {}); }, [entity, id]);
  if (!d) return null;
  const send = async (body: string, photo: string) => { try { const r = await api(`${base}/${entity}/${id}`, { method: 'POST', json: { body, photo, visibility: ['owner', ...vis] } }); if (r.told?.length) toast(`Told ${r.told.join(', ')}.`); load(); return true; } catch (e: any) { toast(e.message); return false; } };
  const roles = ['dispatcher', 'office', 'field', 'sales', ...(d.customerCan ? ['customer'] : [])];
  return (
    <div className="sheet comments noprint">
      <div className="sheet-h"><h2>{title}</h2><span className="tiny mute">{d.comments.length || ''}</span></div>
      <div className="comments-b">
        {d.comments.length === 0 && <div className="small mute" style={{ padding: '4px 0 8px' }}>{customer ? 'Questions or notes for the crew and office.' : 'Notes, gate codes, photos, questions. Choose who sees each one.'}</div>}
        {d.comments.map((x: any) => (
          <div key={x.id} className="post">
            <div className={`avatar r-${x.author_role}`}>{initials(x.author)}</div>
            <div className="post-b">
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}><b className="small">{x.author}</b><span className="tiny mute">{ROLE_LABEL[x.author_role] ?? ''} · {ago(x.created_at)}</span>{!customer && <span className={`vis ${x.visibility.includes('customer') ? 'cust' : ''}`}>{x.visibility.includes('customer') ? 'Customer can see' : x.visibility.filter((r: string) => r !== 'owner').length < 4 ? `Only ${x.visibility.filter((r: string) => r !== 'owner').map((r: string) => ROLE_LABEL[r]).join(', ') || 'owner'}` : 'Team'}</span>}{x.mine && <button className="linkbtn tiny" onClick={async () => { await api(`${base}/${x.id}`, { method: 'DELETE' }); load(); }}>Remove</button>}</div>
              {x.body && <div className="post-t"><Body text={x.body} /></div>}
              {x.photo && <a href={x.photo} target="_blank" rel="noreferrer"><img className="post-img" src={x.photo} alt="" loading="lazy" /></a>}
            </div>
          </div>
        ))}
      </div>
      <Composer members={members} placeholder={customer ? 'Write to the crew and office…' : 'Add a comment… @ to mention'} onSend={send}>
        {!customer && <details className="vis-pick"><summary className="btn ghost sm">Seen by: {vis.includes('customer') ? 'team + customer' : vis.length >= 4 ? 'team' : vis.map(r => ROLE_LABEL[r]).join(', ')}</summary><div className="vis-menu">{roles.map(r => <label key={r} className="row small" style={{ gap: 8 }}><input type="checkbox" checked={vis.includes(r)} onChange={e => setVis(e.target.checked ? [...vis, r] : vis.filter(x => x !== r))} />{ROLE_LABEL[r]}</label>)}<div className="tiny mute">The owner sees everything.</div></div></details>}
      </Composer>
    </div>
  );
}
