import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const timeZone = 'Europe/Vienna';
const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const schedules = new Map([
  ['30 8 * * *', { start: 8 * 60 + 30, slot: '08:30' }],
  ['15 9 * * *', { start: 9 * 60 + 15, slot: '09:15' }],
]);

export function viennaBlogSlot({ now = new Date(), event = '', schedule = '' } = {}) {
  if (event === 'workflow_dispatch') return { run: true, reason: 'manual-dispatch' };
  if (event !== 'schedule') return { run: false, reason: 'checks-only' };
  const scheduled = schedules.get(schedule.trim().replace(/\s+/gu, ' '));
  if (!scheduled) return { run: false, reason: 'unknown-cron' };
  const localTime = clock.format(now);
  const [hour, minute] = localTime.split(':').map(Number);
  const localMinute = hour * 60 + minute;
  const slot = `${scheduled.slot} ${timeZone}`;
  // GitHub can deliver both morning schedules hours late. Allow delayed runs
  // on the Vienna day, reserving 30 minutes before the calendar changes.
  if (localMinute < scheduled.start) return { run: false, slot, localTime, reason: 'before-slot' };
  if (localMinute >= 23 * 60 + 30) return { run: false, slot, localTime, reason: 'outside-vienna-day-window' };
  return { run: true, slot, localTime, reason: 'scheduled' };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = viennaBlogSlot({ event: process.env.GITHUB_EVENT_NAME, schedule: process.env.BLOG_CRON });
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${result.run}\n`);
  console.log(JSON.stringify(result));
}
