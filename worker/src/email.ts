// Azure Communication Services Email (REST, HMAC-SHA256 auth). Billed to the Azure subscription.
import type { Env } from './env';

const enc = new TextEncoder();
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));

/** A signed POST to an Azure Communication Services resource (email, or SMS on its own resource). */
export async function acsFetch(endpoint: string, accessKey: string, pathAndQuery: string, body: string) {
  const url = new URL(endpoint + pathAndQuery);
  const date = new Date().toUTCString();
  const contentHash = b64(await crypto.subtle.digest('SHA-256', enc.encode(body)));
  const toSign = `POST\n${url.pathname}${url.search}\n${date};${url.host};${contentHash}`;
  const keyBytes = Uint8Array.from(atob(accessKey), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64(await crypto.subtle.sign('HMAC', key, enc.encode(toSign)));
  return fetch(url, {
    method: 'POST', body,
    headers: {
      'content-type': 'application/json', 'x-ms-date': date, 'x-ms-content-sha256': contentHash,
      authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${sig}`,
    },
  });
}

export async function sendEmail(env: Env, to: string[], subject: string, html: string, text: string) {
  const body = JSON.stringify({
    senderAddress: env.MAIL_FROM,
    recipients: { to: to.map(address => ({ address })) },
    content: { subject, html, plainText: text },
  });
  const r = await acsFetch(env.ACS_ENDPOINT, env.ACS_KEY, '/emails:send?api-version=2023-03-31', body);
  if (r.status !== 202) throw new Error(`ACS email ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json() as { id: string }).id;
}

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function shell(title: string, inner: string) {
  return `<!doctype html><html><body style="margin:0;background:#f4f1ea;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1d1b16">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table width="640" cellpadding="0" cellspacing="0" style="max-width:640px;background:#fffdf8;border:1px solid #e3ddcf;border-radius:10px">
<tr><td style="padding:18px 24px;border-bottom:1px solid #e3ddcf;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#7a705c">Service Road Ops · ${esc(title)}</td></tr>
<tr><td style="padding:22px 24px;font-size:15px;line-height:1.55">${inner}</td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid #e3ddcf;font-size:11px;color:#9a907b">Every fact in this message links to its public or team source. Built by Service Road.</td></tr>
</table></td></tr></table></body></html>`;
}
