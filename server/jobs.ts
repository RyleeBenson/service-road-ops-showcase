// Runs one scheduled job and exits: `node dist/jobs.mjs <name|cron>` (names in server/cron.ts JOBS).
// Meant for Azure Container Apps scheduled jobs (same image as the web app), one per entry in JOBS.
// Exit code 0 when it succeeded, 1 when it failed, so Azure marks the execution failed and can alert.
import { buildEnv } from './env';
import { runCron, JOBS } from './cron';

const which = process.argv[2];
if (!which || !JOBS.some(j => j.name === which || j.cron === which)) {
  console.error(`Usage: node dist/jobs.mjs <job>\nJobs: ${JOBS.map(j => j.name).join(', ')}`);
  process.exit(2);
}
const ok = await runCron(buildEnv(), which, process.env.CONTAINER_APP_JOB_NAME ? `job:${process.env.CONTAINER_APP_JOB_NAME}` : 'cli');
console.log(`job ${which} ${ok ? 'finished' : 'failed'}`);
process.exit(ok ? 0 : 1);
