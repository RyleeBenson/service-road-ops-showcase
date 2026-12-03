// The timeline: every change is one event, linked to every entity it touched (job, unit, person, customer).
export type Entity = 'unit' | 'person' | 'customer' | 'job' | 'site';
export interface EventIn { kind: string; title: string; body?: string; actor?: string; at?: string; sample?: boolean; links: [Entity, string | null | undefined][] }

export async function logEvent(db: D1Database, e: EventIn) {
  const r = await db.prepare('INSERT INTO events (at,kind,title,body,actor,sample) VALUES (?,?,?,?,?,?)')
    .bind(e.at ?? new Date().toISOString(), e.kind, e.title.slice(0, 300), (e.body ?? '').slice(0, 2000), e.actor ?? '', e.sample ? 1 : 0).run();
  const id = r.meta.last_row_id;
  const links = [...new Map(e.links.filter(l => l[1]).map(l => [`${l[0]}:${l[1]}`, l])).values()];
  if (links.length) await db.batch(links.map(([ent, eid]) => db.prepare('INSERT OR IGNORE INTO event_links (event_id,entity,entity_id) VALUES (?,?,?)').bind(id, ent, eid)));
  return id;
}

/** Many events at once (imports, sample data): explicit ids so everything goes in a few batches. */
export async function logEvents(db: D1Database, list: EventIn[]) {
  if (!list.length) return;
  let id = ((await db.prepare('SELECT COALESCE(MAX(id),0) n FROM events').first<{ n: number }>())?.n ?? 0);
  const st: D1PreparedStatement[] = [];
  for (const e of list) {
    id++;
    st.push(db.prepare('INSERT INTO events (id,at,kind,title,body,actor,sample) VALUES (?,?,?,?,?,?,?)').bind(id, e.at ?? new Date().toISOString(), e.kind, e.title.slice(0, 300), (e.body ?? '').slice(0, 2000), e.actor ?? '', e.sample ? 1 : 0));
    const seen = new Set<string>();
    for (const [ent, eid] of e.links) { if (!eid || seen.has(ent + eid)) continue; seen.add(ent + eid); st.push(db.prepare('INSERT OR IGNORE INTO event_links (event_id,entity,entity_id) VALUES (?,?,?)').bind(id, ent, eid)); }
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
}

export async function timeline(db: D1Database, entity: Entity, id: string, limit = 200) {
  const rows = (await db.prepare(
    `SELECT e.id,e.at,e.kind,e.title,e.body,e.actor,e.sample,(SELECT GROUP_CONCAT(l2.entity||':'||l2.entity_id) FROM event_links l2 WHERE l2.event_id=e.id) links
     FROM event_links l JOIN events e ON e.id=l.event_id WHERE l.entity=? AND l.entity_id=? ORDER BY e.at DESC, e.id DESC LIMIT ?`,
  ).bind(entity, id, limit).all<any>()).results;
  return rows.map(r => ({ ...r, links: String(r.links ?? '').split(',').filter(Boolean).map((s: string) => { const i = s.indexOf(':'); return { entity: s.slice(0, i), id: s.slice(i + 1) }; }) }));
}
