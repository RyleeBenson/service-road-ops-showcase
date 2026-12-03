// Market or Team mode (docs/TIERS-PLAN.md). The server enforces it; these only show the switch and hide what the
// server would refuse anyway.
import { useEffect, useState } from 'react';
import { api } from './api';
import { Link, useSession } from './ui';

export interface Access { mode: string; locked: boolean; plan: string }
let cached: Promise<Access> | null = null;
export function useAccess() {
  const [acc, setAcc] = useState<Access | null>(null);
  useEffect(() => {
    cached ??= api<Access>('/api/explore/me').catch(() => ({ mode: 'market', locked: false, plan: 'team' }));
    cached.then(setAcc);
  }, []);
  return acc;
}
export const MARKET_PATHS = /^\/(sales$|map$|operators|facilities|dispatch|reports$|r\/)/;
export const TEAM_ROLES = ['owner', 'dispatcher', 'office', 'sales'];

export function ModeSwitch({ acc }: { acc: Access | null }) {
  const { user } = useSession();
  if (!acc) return null;
  if (acc.locked) return <div className="mode-lock">Team mode · set by an owner</div>;
  async function pick(mode: string) {
    if (mode === acc!.mode) return;
    try {
      await api('/api/explore/mode', { method: 'POST', json: { mode } });
      // Demo guests share one account, so their choice lives in this browser.
      if (user?.id.startsWith('guest-')) { if (mode === 'team') localStorage.setItem('mode', 'team'); else localStorage.removeItem('mode'); }
      location.href = mode === 'team' ? '/dash' : '/';
    } catch (e: any) { alert(e.message); }
  }
  return <div className="seg mode-sw" role="group" aria-label="Mode"><button className={acc.mode !== 'team' ? 'on' : ''} aria-pressed={acc.mode !== 'team'} onClick={() => pick('market')}>Market</button><button className={acc.mode === 'team' ? 'on' : ''} aria-pressed={acc.mode === 'team'} onClick={() => pick('team')}>Team</button></div>;
}

export function TeamModeNotice({ locked }: { locked: boolean }) {
  return <div className="sheet"><div className="empty"><h2 style={{ marginBottom: 6 }}>You are in Team mode</h2><p>{locked ? 'Your company keeps everyone in Team mode, so market screens are off.' : 'Team mode shows only your own company. Switch to Market at the top of the menu to see this.'}</p><Link to="/dash" className="btn">Open the Team dashboard</Link></div></div>;
}
