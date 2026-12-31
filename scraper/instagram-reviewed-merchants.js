import { readFileSync } from 'node:fs';
import { moderatedInstagramSeeds } from './instagram-food-bloggers.js';

// Only source discovery. Neither a reviewed handle nor its reference proves
// the location, ownership, benefit or validity of any particular post.
const review = JSON.parse(readFileSync(new URL('./instagram-reviewed-merchants.json', import.meta.url), 'utf8'));
const reviewedAt = Date.parse(review.reviewedAt);
const hour = 3600000;
const retries = new Map(review.merchants.filter(row => row.retry).map(row => [row.username, row.retry]));

export function reviewedMerchants(moderation, now) {
  if (!(+now >= reviewedAt)) return [];
  return moderatedInstagramSeeds(review.merchants, moderation);
}

// A one-off second look at the exact local timer seen in this review. A new
// error, a longer retry deadline or a subsequent attempt cancels the exception.
// Only selection sees this view. The original state remains authoritative
// until a real reply clears the failure or replaces it with a new one.
export function reviewedAccountSchedule(catalog, state, failures, now) {
  if (!(+now >= reviewedAt) || +now >= reviewedAt + 7 * 24 * hour) return { ...state, sourceFailures: failures };
  const accounts = { ...failures.accounts };
  const retryAfter = { ...state.accountRetryAfter };
  for (const account of catalog) {
    const name = account.username;
    const retry = retries.get(name);
    if (!retry || account.blockedByModeration || !account.origins?.includes('reviewed-vienna-gastro')) continue;
    const failure = state.sourceFailures?.accounts?.[name];
    const last = Date.parse(retry.lastAt);
    const hours = retry.code === '110' ? 720 : retry.code === 'media-collection-unavailable' ? 72 : 0;
    const due = last + hours * hour;
    const release = Math.max(reviewedAt, last + 24 * hour);
    if (!hours || !failure || failure.code !== retry.code || failure.lastAt !== retry.lastAt
        || failure.cooldownHours !== hours || Date.parse(failure.cooldownUntil) !== due
        || Date.parse(accounts[name]?.cooldownUntil) !== due
        || (retryAfter[name] != null && Date.parse(retryAfter[name]) !== due)
        || failure.retryAt || failure.retryAfter || failure.reviewAttemptedAt || !(+now >= release && +now < due)
        || Date.parse(state.dailyCoverage?.attemptedAt?.[name]) >= release
        || Date.parse(state.accountPerformance?.[name]?.lastRunAt) >= release) continue;
    delete accounts[name];
    retryAfter[name] = new Date(release).toISOString();
  }
  return { ...state, sourceFailures: { ...failures, accounts }, accountRetryAfter: retryAfter };
}

// A transient error or failed publication can preserve the original timer.
// Retain the attempt across midnight without treating it as a success.
export function recordReviewedAttempts(failures, receipts) {
  for (const [name, at] of receipts) {
    const remaining = failures.accounts?.[name];
    const retry = retries.get(name);
    if (remaining && retry && retry.lastAt === remaining.lastAt && retry.code === remaining.code
        && Date.parse(remaining.cooldownUntil) > +at) {
      failures.accounts[name] = { ...remaining, reviewAttemptedAt: at.toISOString() };
    }
  }
}
