// Industry headlines for the market side (docs/TIERS-PLAN.md): title, link, source and date from public feeds.
// We link out to the original; we don't copy articles. Government feeds only until the founder approves others
// (commercial sites such as BOE Report publish RSS, but their terms need a look first).
import type { Env } from './env';

export const FEEDS: { source: string; url: string; filter?: RegExp }[] = [
  // Government of Canada news API (Open Government Licence – Canada). NRCan covers more than energy, so keep energy items.
  { source: 'Natural Resources Canada', url: 'https://api.io.canada.ca/io-server/gc/news/en/v2?dept=naturalresourcescanada&sort=publishedDate&orderBy=desc&pick=50&format=atom', filter: /\b(oil|gas|lng|pipelines?|petroleum|hydrogen|alberta|wells?|drilling|oilsands|oil sands|methane|upstream|refiner(y|ies))\b/i },
];

const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&#8217;/g, '’').replace(/\s+/g, ' ').trim();
const tag = (xml: string, t: string) => { const m = new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`).exec(xml); return m ? decode(m[1]) : ''; };

/** Parse RSS <item> or Atom <entry> into headlines. Exported for the test. */
export function parseFeed(xml: string) {
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/(item|entry)>/g) ?? [];
  return blocks.map(b => {
    const link = /<link[^>]*href="([^"]+)"/.exec(b)?.[1] ?? tag(b, 'link');
    const when = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated');
    const t = Date.parse(when);
    return { title: tag(b, 'title').slice(0, 300), link: link.trim(), summary: tag(b, 'summary').slice(0, 400) || tag(b, 'description').slice(0, 400), published_at: Number.isFinite(t) ? new Date(t).toISOString() : '' };
  }).filter(x => x.title && /^https:\/\//.test(x.link) && x.published_at);
}

export async function ingestNews(env: Env) {
  const log: string[] = [];
  for (const f of FEEDS) {
    try {
      const r = await fetch(f.url, { headers: { 'user-agent': 'ServiceRoadOps/1.0 (+https://serviceroad.ca)' }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) { log.push(`${f.source}: HTTP ${r.status}`); continue; }
      const items = parseFeed(await r.text()).filter(x => !f.filter || f.filter.test(x.title));   // title only: every NRCan release names the Minister of Energy
      for (const x of items) {
        const id = (await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x.link))).slice(0, 12);
        const hex = [...new Uint8Array(id)].map(b => b.toString(16).padStart(2, '0')).join('');
        await env.DB.prepare('INSERT OR REPLACE INTO news_items (id,source,title,link,summary,published_at,fetched_at) VALUES (?,?,?,?,?,?,?)').bind(hex, f.source, x.title, x.link, x.summary, x.published_at, new Date().toISOString()).run();
      }
      log.push(`${f.source}: ${items.length}`);
    } catch (e: any) { log.push(`${f.source}: ${e.message}`); }
  }
  await env.DB.prepare('DELETE FROM news_items WHERE published_at < ?').bind(new Date(Date.now() - 120 * 86400_000).toISOString()).run();
  return log;
}
