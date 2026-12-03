import type { Report, Evidence } from './agent';
import { esc, shell } from './email';

const gmaps = (lat: number, lon: number) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`;
const hrs = (m: number) => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;

export function reportEmail(r: Report, evidence: Evidence[], reportUrl: string, appUrl: string) {
  const evIndex = new Map(evidence.map((e, i) => [e.id, i + 1]));
  const cite = (ids: string[]) => ids.map(id => evIndex.get(id)).filter(Boolean).map(n => `<sup style="color:#9a6b1f">[${n}]</sup>`).join('');
  const legs = r.route?.legs ?? [];
  const stops = r.stops.map((s, i) => {
    const leg = legs[i];
    const contacts = s.contacts.length
      ? s.contacts.map(c => `${esc(c.name)} (${esc(c.role)}) ${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''} ${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ''}${cite([c.cite])}`).join('<br>')
      : '<span style="color:#9a907b">No contact on file</span>';
    return `<tr><td style="padding:14px 0;border-top:1px solid #eee6d6;vertical-align:top;width:28px;font-weight:700;color:#9a6b1f">${i + 1}</td>
<td style="padding:14px 0;border-top:1px solid #eee6d6">
<div style="font-weight:600">${esc(s.name)}</div>
<div style="font-size:13px;color:#7a705c">${esc(s.operator ?? '')} · ${esc(s.lsd ?? '')}${leg ? ` · ${leg.km} km, ${hrs(leg.minutes)} from previous` : ''}</div>
<div style="margin:6px 0">${esc(s.why)}${cite(s.cites)}</div>
<img src="${appUrl}/api/sat-public/${encodeURIComponent(s.evidence)}?lat=${s.lat}&lon=${s.lon}" width="560" style="width:100%;max-width:560px;border-radius:6px;display:block;margin:6px 0" alt="Satellite view">
<div style="font-size:13px">${contacts}</div>
<div style="font-size:13px;margin-top:6px"><a href="${gmaps(s.lat, s.lon)}">Navigate</a> · ${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}</div>
</td></tr>`;
  }).join('');
  const list = (title: string, items: { text: string; cites: string[] }[]) => items.length ? `<h3 style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#7a705c;margin:22px 0 6px">${title}</h3><ul style="margin:0;padding-left:18px">${items.map(f => `<li style="margin:4px 0">${esc(f.text)}${cite(f.cites)}</li>`).join('')}</ul>` : '';
  const html = shell('Dispatch report', `
<h2 style="margin:0 0 6px;font-size:21px">${esc(r.title)}</h2>
<p style="margin:0 0 14px;color:#4a4436">${esc(r.summary)}</p>
${r.route ? `<p style="margin:0 0 10px;font-size:14px"><b>${r.stops.length} stops</b> · ${r.route.totalKm} km · ${hrs(r.route.totalMinutes)} driving from ${esc(r.route.origin.label)} (Azure Maps, truck routing)</p>` : ''}
<p style="margin:0 0 6px"><a href="${reportUrl}" style="display:inline-block;background:#1d1b16;color:#fffdf8;padding:10px 16px;border-radius:6px;text-decoration:none">Open full report with map</a></p>
<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px">${stops}</table>
${list('Findings', r.findings)}${list('Next actions', r.next_actions)}
${r.gaps.length ? `<h3 style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#7a705c;margin:22px 0 6px">Not in the data</h3><ul style="margin:0;padding-left:18px;color:#7a705c">${r.gaps.map(g => `<li>${esc(g)}</li>`).join('')}</ul>` : ''}
<h3 style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#7a705c;margin:22px 0 6px">Evidence</h3>
<ol style="margin:0;padding-left:18px;font-size:12px;color:#7a705c">${evidence.map(e => `<li>${esc(e.label)} — ${e.url ? `<a href="${e.url}">${esc(e.source)}</a>` : esc(e.source)}</li>`).join('')}</ol>`);
  const text = `${r.title}\n\n${r.summary}\n\n` + r.stops.map((s, i) => `${i + 1}. ${s.name} (${s.operator ?? ''}, ${s.lsd ?? ''})\n   ${s.why}\n   Navigate: ${gmaps(s.lat, s.lon)}`).join('\n') + `\n\nFull report: ${reportUrl}`;
  return { html, text };
}
