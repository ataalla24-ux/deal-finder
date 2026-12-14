import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
const signature = (key, message) => createHmac('sha256', key).update(message).digest('base64url');
const idOf = url => /^https:\/\/www\.tiktok\.com\/@[\w.-]{1,40}\/video\/(\d{16,22})\/?$/.exec(url)?.[1];
const target = 1200;

// Only opaque, day-specific HMACs travel between jobs. The short-lived artifact
// contains neither the key nor any video ID, URL, caption or account data.
export function dailyTikTokCounter({ secret, started, previous, proof, runId }) {
  const day = viennaDay.format(started);
  const key = /^[A-Za-z0-9+/]{43}=$/.test(secret || '')
    ? signature(Buffer.from(secret, 'base64'), 'freefinder:volume:v1:' + day) : null;
  const priorId = String(previous?.runProvenance?.runId || '');
  const previousDate = Date.parse(previous?.finishedAt);
  const priorToday = Number.isFinite(previousDate) && viennaDay.format(previousDate) === day;
  let continuity = priorToday ? 'partial' : 'first-run';
  const entries = new Set();
  const add = url => {
    const id = idOf(url);
    if (id) entries.add(key ? signature(key, 'video:' + id) : id);
  };
  if (key && priorToday && priorId !== runId && previousDate <= +started) {
    const signed = values => signature(key, JSON.stringify([priorId, values]));
    if (Array.isArray(proof?.values) && proof.values.length <= 5000
        && proof.values.every(v => typeof v === 'string' && /^[\w-]{43}$/.test(v))
        && proof.mac === signed(proof.values)) {
      for (const v of proof.values) entries.add(v);
      continuity = previous.dailyCoverage?.continuity === 'partial' ? 'partial' : 'continued';
    } else if (!previous.dailyCoverage && previous.cloudSession?.authenticated === false
      && previous.coverage?.directRowsChecked === 0 && previous.accepted === 0
      && previous.coverage.publicPagesWithDatedOriginal === previous.coverage.publicPageAttempts
      && previous.coverage.publicPageAttempts === previous.rejected?.length
      && Array.isArray(previous.rejected) && viennaDay.format(Date.parse(previous.startedAt) || 0) === day) {
      // Migrate only a fully evidenced public run. Never count index links.
      for (const r of previous.rejected) add(r.url);
      if (entries.size !== previous.coverage.uniquePublicVideosChecked) entries.clear();
      else continuity = 'public-baseline';
    }
  }
  const before = entries.size;
  const current = new Set();
  return {
    observe(url) {
      const id = idOf(url);
      if (id) { current.add(id); add(url); }
    },
    // Independent of the day's carry-over and valid across midnight. Only
    // dated, classified originals observed by this invocation enter current.
    runCoverage() {
      return { target, uniqueChecked: current.size, targetReached: current.size >= target };
    },
    finish(finished) {
      // A boundary-spanning run must never be credited wholesale to either day.
      if (viennaDay.format(finished) !== day || +finished < +started) {
        return { summary: { day, target, continuity: 'midnight', uniqueChecked: null, targetReached: false } };
      }
      const values = [...entries];
      const summary = { day, target, continuity, checkedThisRun: current.size, addedThisRun: entries.size - before,
        uniqueChecked: entries.size, targetReached: entries.size >= target };
      const receipt = key && /^\d+$/.test(runId) && values.length <= 5000
        ? { values, mac: signature(key, JSON.stringify([runId, values])) } : null;
      return { summary, receipt };
    },
  };
}

export function startDailyTikTokCounter(previous, started, env = process.env) {
  let proof;
  try {
    const file = path.join(env.RUNNER_TEMP, 'tiktok-volume-input', 'volume.json');
    if (fs.statSync(file).size <= 250000) proof = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* Missing receipt means lower bound only. */ }
  return dailyTikTokCounter({ secret: env.TIKTOK_SESSION_ENCRYPTION_KEY, started, previous, proof, runId: env.GITHUB_RUN_ID });
}
