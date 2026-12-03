// Client-side types and helpers for the operations module (fleet, people, customers, jobs, board).
import { createContext, useContext } from 'react';

export interface UnitType { code: string; label: string; licence_class: number; air_brake: number; tickets: string; crew_size: number; powered: number; sort: number }
export interface Yard { id: string; name: string; lat: number | null; lon: number | null; sample: number }
export interface Meta {
  viewing: string | null; personId: string | null; customerId: string | null;
  company: { id: string; name: string; timezone: string }; role: string; permissions: string[];
  settings: { dayStart: number; dayEnd: number; warnHours: number; maxHours: number; expiryWarnDays: number; autoSheets: boolean; presentation?: boolean };
  today: string; yards: Yard[]; types: UnitType[]; sample: boolean; counts: { units: number; people: number; customers: number; jobs: number };
}
export const MetaCtx = createContext<{ meta: Meta | null; reload: () => void }>({ meta: null, reload: () => {} });
export const useMeta = () => useContext(MetaCtx);
export const can = (m: Meta | null, p: string) => !!m?.permissions.includes(p);

export interface Conflict { level: 'block' | 'warn'; code: string; msg: string; person_id?: string; unit_id?: string }
export interface CrewRef { person_id: string; name: string; role: string }
export interface Booking { lat?: number | null; lon?: number | null; id: string; unit_id: string; job_id: string | null; kind: 'job' | 'maintenance' | 'reserved'; start_at: string; end_at: string; note: string; number?: string; title?: string; job_status?: string; priority?: string; customer?: string; lsd?: string; site_name?: string; crew: CrewRef[]; sample?: number; needs_unit?: DownUnit | null }
export interface DownUnit { unit_no: string; status: string; reason: string }
export interface Need { type: string; qty: number; booked: number }
export interface BoardJob { id: string; number: string; title: string; scope: string; customer: string; customer_id: string; site_name: string; lsd: string; req_date: string; req_start: string; hours: number; needs: Need[]; crew_size: number; status: string; priority: string; open: number; missingCrew: number; down: (DownUnit & { booking_id: string; start_at: string; end_at: string })[]; notes: string; lat: number | null; lon: number | null }
export interface Qual { ok: boolean; blocks: string[]; warns: string[] }
export interface BoardUnit { id: string; unit_no: string; type: string; yard_id: string; yard: string; make: string; model: string; status: string; status_note: string; blocks: string[]; warns: string[]; hours: number; sample: number }
export interface BoardPerson { id: string; name: string; position: string; yard_id: string; yard: string; phone: string; licence_class: number | null; air_brake: number; status: string; off: { start_date: string; end_date: string; reason: string } | null; hours: number; bookings: string[]; quals: Record<string, Qual>; swamper: Qual; sample: number }
export interface Board { date: string; today: string; settings: Meta['settings']; yards: Yard[]; types: UnitType[]; units: BoardUnit[]; people: BoardPerson[]; bookings: Booking[]; jobs: BoardJob[] }

export const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
export const hm = (iso: string) => iso.slice(11, 16);
export const hoursOf = (iso: string, day: string) => (Date.parse(iso + ':00Z') - Date.parse(day + 'T00:00:00Z')) / 3600_000;
export const isoAt = (day: string, hours: number) => new Date(Date.parse(day + 'T00:00:00Z') + Math.round(hours * 4) / 4 * 3600_000).toISOString().slice(0, 16);
export const endOf = (start: string, hours: number) => new Date(Date.parse(start + ':00Z') + hours * 3600_000).toISOString().slice(0, 16);
export const dayLabel = (d: string, opts: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' }) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-CA', { ...opts, timeZone: 'UTC' });
export const shortName = (n: string) => { const [f, ...r] = n.split(' '); return r.length ? `${f} ${r[r.length - 1][0]}.` : f; };
export const typeLabel = (types: UnitType[], code: string) => types.find(t => t.code === code)?.label ?? code;
export const plural = (n: number, w: string, p = w + 's') => `${n} ${n === 1 ? w : p}`;
export const daysFrom = (a: string, b: string) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400_000);

export const JOB_STATUS: Record<string, { label: string; tone: string }> = {
  requested: { label: 'Requested', tone: 'amber' }, scheduled: { label: 'Scheduled', tone: 'blue' }, dispatched: { label: 'Dispatched', tone: 'blue' },
  on_site: { label: 'On site', tone: 'green' }, complete: { label: 'Complete', tone: 'green' }, ticketed: { label: 'Ticketed', tone: '' }, invoiced: { label: 'Invoiced', tone: '' }, cancelled: { label: 'Cancelled', tone: 'red' },
};
export const UNIT_STATUS: Record<string, { label: string; tone: string }> = {
  active: { label: 'Active', tone: 'green' }, in_shop: { label: 'In shop', tone: 'amber' }, out_of_service: { label: 'Out of service', tone: 'red' }, retired: { label: 'Retired', tone: '' },
};
