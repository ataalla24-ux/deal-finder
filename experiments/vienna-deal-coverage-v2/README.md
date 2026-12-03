# Vienna deal coverage V2

Independent, review-only pilot. It does not publish to the approval queue, feed,
app or notifications. The accompanying source registry adds metadata to existing
merchant reads; credentials, billing, provider limits and schedules are unchanged.
The Vorteilsclub is explicitly excluded. TikTok access and login state are unchanged.

## What runs

- **Web:** derive a domain registry from the existing OSM-attributed Vienna
  directory, with a stated Vienna postcode and street. Exclude domains checked
  successfully by the existing website scanner or this pilot in the last three
  days. Failed attempts retain their recovery and provider pauses. Prioritize
  known offer paths and rotate fairly across districts and categories, with
  oldest successful reads first. Follow at most one explicitly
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
The one-week job publishes aggregate counts and a sanitized review artifact.
Candidate references contain a canonical public link, evidence hash, structured
benefit and validity, and available district and category labels. Original copy,
addresses, free-form errors and full held rows stay in the local run report.
No new paid API or model is used.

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

## Source inventory and measurement

`node scripts/build-vienna-coverage.mjs --write` rebuilds only
`reviews/vienna-coverage-registry.json` and `docs/vienna-coverage-report.json`.
The ordinary merchant workflow runs it after its existing bounded scan. Branches,
businesses and linked sources remain distinct. Profile mentions are leads, not
verified ownership. District additions require an exact stored, independently
verified address; they do not change app map pins or the original directory.
Facebook and TikTok profile links found during ordinary reads are future leads,
not evidence of working organic platform access. Missing categories remain gaps.

`node scripts/vienna-coverage-funnel.mjs --write` writes only
`docs/vienna-coverage-funnel.json` after the ordinary central dispatch. It separates
inventory, latest-run candidates, matched Slack/approval/publication receipts and
validation holds. Each cohort keeps its actual snapshot time. Seen keys and repo
feed rows are not proof of Slack delivery or a current HTTP publication check.
Optional report failures do not block the existing collectors or dispatch.

Neither report makes network or model calls. The pilot artifact also includes
these aggregate reports, their build outcome and exact GitHub source/run identity.
Saved Instagram evidence and offline replay results are explicitly separate from
new reads and real discoveries.

An optional independently curated `reviews/vienna-reference-offers.json` uses
`version: 1`, a UTC `window` with `from`/`to`, and an `offers` array. Every item needs
`id`, `originalUrl`, `verifiedAt`, Vienna-postcode `district`, `category`, `source`,
and optional independently confirmed URL `aliases`. No reference sample is
invented from our own discoveries. Partial evidence cannot establish missed
offers; mutable website URLs cannot prove the identity of a campaign. Citywide
recall remains unknown until an appropriate independent sample exists.
