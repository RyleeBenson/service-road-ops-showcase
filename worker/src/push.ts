// Web Push (VAPID) to the phone's home-screen app. Works on iOS 16.4+ (installed PWA) and Android.
import { buildPushHTTPRequest } from '@pushforge/builder';
import type { Env } from './env';

export async function pushToUser(env: Env, userId: string, payload: { title: string; body: string; url: string }) {
  const subs = await env.DB.prepare('SELECT endpoint, subscription FROM push_subscriptions WHERE user_id=?').bind(userId).all<{ endpoint: string; subscription: string }>();
  let sent = 0;
  for (const s of subs.results) {
    try {
      const { endpoint, headers, body } = await buildPushHTTPRequest({
        privateJWK: JSON.parse(env.VAPID_PRIVATE_JWK),
        subscription: JSON.parse(s.subscription),
        message: { payload, adminContact: env.ADMIN_CONTACT, options: { ttl: 3600, urgency: 'high' } },
      });
      const r = await fetch(endpoint, { method: 'POST', headers, body });
      if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').bind(s.endpoint).run();
      else if (r.ok) sent++;
    } catch { /* one bad device never blocks the others */ }
  }
  return sent;
}
