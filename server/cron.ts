// The scheduled jobs, in one place: their times (UTC), names, how stale each may get before it's an alert,
// and a runner that waits for the work to finish and records the run in job_runs.
// Used by server/main.ts (in-process, today) and server/jobs.ts (one Azure Container Apps job per run, later).
import worker from '../worker/src/index';

export const JOBS: { cron: string; name: string; staleMin: number }[] = [
  { cron: '30 12 * * *', name: 'aer-ingest', staleMin: 26 * 60 },
  { cron: '15 13 * * *', name: 'morning-brief', staleMin: 26 * 60 },
  { cron: '0 2 * * *', name: 'crew-sheets', staleMin: 26 * 60 },
  { cron: '0 14 * * 1', name: 'monday-reports', staleMin: 8 * 24 * 60 },
  { cron: '0 8 * * *', name: 'nightly-roll', staleMin: 26 * 60 },
  { cron: '*/5 * * * *', name: 'journey-watch', staleMin: 15 },
  { cron: '*/15 * * * *', name: 'reports-and-reminders', staleMin: 40 },
];

export function matches(expr: string, d: Date) {
  const [m, h, , , dow] = expr.split(' ');
  const minOk = m === '*' || (m.startsWith('*/') ? d.getUTCMinutes() % +m.slice(2) === 0 : +m === d.getUTCMinutes());
  return minOk && (h === '*' || +h === d.getUTCHours()) && (dow === '*' || +dow === d.getUTCDay());
}

/** Run one scheduled job to completion and record it. Returns true when every task in it succeeded. */
export async function runCron(env: any, cron: string, runner: string) {
  const job = JOBS.find(j => j.cron === cron || j.name === cron);
  if (!job) throw new Error(`Unknown job: ${cron}`);
  const started = new Date();
  const tasks: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { tasks.push(p); }, passThroughOnException() {}, props: {} } as any;
  let error = '';
  try {
    await worker.scheduled({ cron: job.cron, scheduledTime: started.getTime(), noRetry() {} } as any, env, ctx);
    const results = await Promise.allSettled(tasks);
    error = results.filter(r => r.status === 'rejected').map(r => String((r as PromiseRejectedResult).reason?.message ?? (r as PromiseRejectedResult).reason)).join('; ');
  } catch (e) { error = (e as Error).message; }
  if (error) console.error(`job ${job.name} failed: ${error}`);
  await env.DB.prepare('INSERT INTO job_runs (cron,name,started_at,finished_at,ok,error,runner) VALUES (?,?,?,?,?,?,?)')
    .bind(job.cron, job.name, started.toISOString(), new Date().toISOString(), error ? 0 : 1, error.slice(0, 1000), runner).run()
    .catch((e: Error) => console.error('job_runs write failed', e.message));
  return !error;
}
