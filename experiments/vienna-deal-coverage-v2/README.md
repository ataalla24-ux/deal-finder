# Vienna deal coverage V2

Independent, review-only pilot. No production scraper, approval, feed, app,
notification, credentials or billing configuration is changed. The
Vorteilsclub is explicitly excluded. TikTok is not changed.

## What runs

- **Web:** derive a domain registry from the existing OSM-attributed Vienna
  directory, with a stated Vienna postcode and street. Exclude domains checked
  by the existing website scanner in the last three days. Prioritize known
  offer paths, rotate across other merchants, follow at most one explicitly
  relevant link per sampled page, same origin only. Scheduled maximum **300
  content requests**, plus at most **360 robots requests**. Successful pages,
  throttles, rejected redirects, and attempts are reported separately.
- **Instagram:** select up to **60 accounts** from a roster of at most **250**,
  prioritizing verified Vienna merchants. Read the existing Graph evidence
  snapshot only. Offline lookup is **not** a fresh account visit. Require a
  recent, accepted original from the selected merchant, Vienna evidence and
  explicit offer terms. Exclude known post IDs across reel/post aliases.
  Unverified handles are discovery leads, not approved profiles. No API calls.
- **Gate:** concrete food/soft-drink benefit, scope and source; no guessed dates,
  paywalled or private pages, shopping checkout, contests, recycled captions or
  re-published entries. Compare against the checked-out feed and shared
  pending list. The private Community inbox is not accessed. The work does not
  revoke or transfer any approval.

Public HTTPS only, pinned public IPv4 plus normal TLS hostname verification,
no redirects, robots-aware host pacing, bounded parallelism, body and time
limits. Pauses and Retry-After are retained when a cooldown state is supplied.
One-week job emits only aggregate counts; candidates and original evidence stay
in the local run report unless separately authorized. No new paid API or model.

## Run locally

```sh
node --test experiments/vienna-deal-coverage-v2/test.mjs
node experiments/vienna-deal-coverage-v2/run.mjs --pages 40 --out /tmp/ff-coverage-review.json --state /tmp/ff-coverage-state.json
```

The report must not already exist. Reuse the state path for cooldowns.
The GitHub workflow is restricted to the morning of 4–10 December 2026 for
scheduled scans (manual tests remain available). Review marginal candidates,
duplicate rate, source coverage and access failures after the week before
expanding the budget or enabling automated intake.
