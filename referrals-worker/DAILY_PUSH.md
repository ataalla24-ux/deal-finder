# Deal notifications

The existing Cloudflare schedule wakes the private DailyDealPush Durable Object.
Vienna local time controls dispatch, including both daylight-saving transitions.
No new scheduler, API key, paid generation or broadcast endpoint is required.

## Consent and routing

| Client and choice | Eligible plans | Window in Vienna | Content |
| --- | --- | --- | --- |
| Policy 5, daily consent 3, adaptiveTiming, no profile | Free, Pro, Plus | By occasion, see below | One regular tip at most, including any morning selection or Sunday recap |
| Policy 5, daily consent 3, neither profile nor timing capability | Free, Pro, Plus | Daily 09:00–10:00 | One public highlight, preferred district if available, or eligible Pro daily deal |
| Policy 5, daily consent 3, enabled profile | Pro, Plus | Within the chosen Vienna hours | One matching deal or event replaces both morning paths |
| Same profile with extra enabled | Pro, Plus | Same hours | At most one additional, newly published match after an accepted regular send |
| Policy 4, explicit marketing consent 3 | Free, Pro, Plus | Daily 09:00–10:00 | Up to one daily tip, including an eligible Pro daily deal |
| Policy 3 to 5, marketing consent 2 | Free, Pro, Plus | Wed and Sun 18:00–19:00 | Weekly selection, discoveries or recap |
| Policy 3 to 5, marketing consent 1 | Free | Wed and Sun 18:00–19:00 | Existing digest choice |
| Policy 2, marketing consent 1 | Free | Mon, Wed and Fri 09:00–10:00 | Legacy marketing tip |
| Pro daily enabled, outside the daily tips cohort | Pro, Plus | Daily 09:00–10:00 | Only the published deal of the day |

The native apps send their current choice on registration. An OS permission
alone never enables marketing. Daily tips require policy 4 or 5, marketingEnabled,
marketingConsentVersion 3 and a valid marketingConsentAt timestamp in ms.
Existing choices retain their frequency. Pre-v4 clients cannot receive
daily_tip. The Pro switch is independent of marketing. An active personal
profile replaces both ordinary paths, even if the personal filters find no match.
Both morning paths share one installation and calendar day claim. An actual
or uncertain morning send blocks the evening slot. Two digest or one-time
concert sends since Monday also block an evening send. Saved deal reminders,
trial reminders, email and referral events have separate controls.

## Repeat protection

Each installation has a rolling seven-day exclusion across all promotional
pushes, including changes in plan, personal settings and delivery windows.
This covers the whole Vienna calendar week and the Sunday to Monday boundary.
All recap items count, including secondary deals. Match the deal ID or the
normalized merchant and offer title. A shared landing page or merchant alone
does not identify a deal. On a conflict, choose another eligible offer within
the same consent and content rules or skip the notification.

The SQLite transaction checks and reserves each offer before contacting APNs
or FCM. Unknown or rejected sends stay reserved. When a token is registered
under a new installation ID only the recent exclusions follow it. The offer
keys expire with the seven-day history. Before the upgrade, receipts had
only IDs, so matching older reposts also needs the original in the feed.
Unrelated installations have independent limits.

## Adaptive timing

Only a policy 5 registration explicitly sending `adaptiveTiming: true` with
daily consent can enter the new windows. Updating a client refreshes its
registration while retaining the user's choices. Other clients keep their
existing windows. A single relevant emoji introduces the actual offer
or occasion, with the merchant and verified terms in the message.
The same templates serve APNs and FCM in German and English.

| Occasion | Vienna window, end excluded |
| --- | --- |
| Breakfast or coffee | 08:30–09:00 |
| Lunch | 10:30–11:30 |
| Dinner | 16:30–18:00 |
| Sunday public recap, up to three current offers in one notification | 18:00–19:00 |

All-day food alternates between lunch and dinner. Events use an earlier
window for an earlier start. The explicit Pro daily selection retains
09:00–10:00. Eligible first-day trial tips can also use this window.
A personal profile takes precedence within its selected hours. Extra
matches still require the separate opt-in and publication freshness checks.
The recap replaces a regular public tip on Sunday and never adds another.
Saved reminders and legacy digests remain separate.

The existing quarter-hour checks wake the dispatcher for timed registrations
even without personal profiles or a regular send. Each check processes pages
of up to 20 installations. The next check can reconsider a missing or stale
offer while its window remains open. A previous delivery attempt, including
an uncertain response, stays blocked. Actual delivery is not scheduled to
the minute. The provider expiry is no later
than the current hour boundary, the window end or an applicable trial limit.
A window with no eligible deal may pass without a notification.

## Policy 5 preferences and selection

Release the compatible worker before distributing policy 5 binaries. Older
servers reject the new registration version. A separate rollout of the apps
is required. No schedule, service, binding, API key or model change is needed.

Registration adds an optional highlightDistrict integer from 1 to 23 to
prioritize a public tip. If no verified match is available there, an eligible
citywide offer may be used. The Pro alternative is personalAlerts version 1.
The profile has a random id, consentAt, categories, freeOnly, radiusMeters,
places, startHour, endHour and extra. All fields are required for an active
profile. It is replaced on changes. Existing devices never acquire a profile
from an earlier consent. A malformed Pro replacement disables delivery.

- Categories are food, events, shopping and travel. The unfiltered public
  highlight draws from food and events. Require valid dates and moderation.
  Reserved IDs remain unavailable to Free. An event must be available today
  and a stated start must follow the delivery hour. A giveaway linked to a
  purchase, 1+1 or minimum spend does not qualify as a free-only match.
- The district and radius are evaluated using published, linked, current map
  points. The personal radius (500, 2000 or 5000 metres) is a hard constraint
  around any of up to three stops. No stop means all Vienna. Missing map
  evidence never expands a requested radius. No GPS, location history, street
  addresses or home/work labels are needed. The 58 selected public stops
  use [Wiener Linien data](https://www.data.gv.at/katalog/dataset/cfba4373-a654-3e0b-80f8-348738169f95)
  rounded to three decimals under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- The profile window defaults to 09:00 through 19:59, with endHour exclusive.
  The existing quarter-hour ticks check waiting profiles. With no eligible
  devices outside normal windows no feed read is needed. A matching primary
  alert is personal_tip. An additional personal_alert requires explicit extra,
  an accepted earlier daily send at least 15 minutes ago, and a distinct
  publication after that send and the profile consent, at most 45 minutes old.
  SQLite claims precede delivery. An ambiguous outcome stops retries.
  Seven-day per-installation deal history spans both slots. Personal delivery
  ignores stale settings if the registration changed during the feed read.
- APNs and FCM receive the opaque profileId, exact dealId, day and expiresAt
  in milliseconds. Delivery expires by the next Vienna hour. Coordinates
  and filters remain with the registration only. Disable, revoke, downgrade
  or replace the profile through registration. APNs can show an in-flight
  background alert before a changed preference reaches the server. The
  sender does not independently verify App Store / Play entitlements.

### First 24 hours of a new trial

The client can include `trialStartedAt` in a policy 5 registration after
confirming a new trial with the store. Use the original purchase timestamp in
integer Unix milliseconds on every retry. The worker treats it as a ranking
hint only. Production Pro or Plus, explicit daily marketing consent 3, a
valid registration and a start no later than its revision are required.
Existing subscribers, Free users and expired hints retain normal selection.
The optional deadline is removed at claim, opt-out or replacement without
a valid hint. Unused deadlines are ignored once expired and age out with
the registration. The push contains no subscription or trial fields.

The next eligible primary tip prefers a current food or drink benefit,
using the selected district or the stricter profile filters and existing
deal history. Less restrictive offers rank ahead of membership, minimum
spend or first-order offers. If there is no suitable benefit the normal
selection still applies, including event-only and no-match preferences.
The trial hint enables no additional delivery. The profile's independent
extra opt-in is unchanged. The primary claim and history prevent a second
trial tip for the same installation, including after an unknown result.

The applicable client windows and personally selected hours still apply.
The trial tip expires at the earlier of the hour boundary and 24 hours after
purchase. If no eligible tick falls in the remaining time or the day's
primary slot was used, a trial tip might never be sent.

## Editorial selection for previous versions and digest subscribers

- The first eligible daily slot prioritizes the current published weekly
  food or drink offer. Its Vienna week, ID, eligibility, title, brand, URL
  and category must match the moderated feed. A later redemption weekday is
  named in the message. An eligible weekly offer also has priority in the
  existing Wednesday or Sunday digest window.
- On Sunday a recap can include up to three valid offers. The first is the
  tap target. Other days prefer the actual daily selection for eligible
  Pro or Plus users with daily notifications enabled. An opted-in daily tips
  user can receive an unlocked tip when the daily deal is unavailable.
- Rank public tips by restaurant variety, last day, freshness and offer value.
  Skip IDs used in that cohort during the previous seven days. Public tips
  and recaps exclude the locked daily IDs. A dated explicit empty daily pick
  is valid. An absent, malformed or stale pick cannot clear a cached lock.
- Require fresh feed data, successful moderation state, manual approval and
  reliable dates. Exclude removed, hidden, sponsored, unsafe or expired deals.
  Verified hours are checked against the applicable day and delivery window.
  No safe choice means no send. The published offer text is preserved, with
  German or English notification headings.

## Operations

DAILY_PUSH_ENABLED controls the Pro daily offer. MARKETING_PUSH_ENABLED
controls advertising, including daily tips. DIGEST_PUSH_ENABLED controls
the legacy evening windows. Set both daily and marketing flags to 0 for
an emergency stop of scheduled deal pushes. Keep bindings, runtime settings
and schedules intact when deploying. The private admin endpoints
`GET /api/push/daily/status` and `GET /api/push/daily/preview` expose aggregate
diagnostics and a read-only content preview. Preview does not apply device
preferences, per-installation caps or actual dispatch windows.

Production devices must have registered in the last 30 days. Records expire
after 60 days. Plans are client-reported and may lag while an app is closed.
Campaign selections are persisted and revalidated for each batch of up to
20 recipients. SQLite claims precede network calls. Unknown results do not
trigger a blind retry. APNs and FCM acceptance alone cannot establish
on-screen display. FCM uses data-only messages. The daily_tip payload carries
the exact dealId, Vienna day and an expiresAt value in milliseconds.
Older daily clients keep their 10:00 Vienna cutoff.

## Verification

Run `node --test referrals-worker/test/*.test.js` and `npm test` in
`merchant-worker` (the first command runs at repository root). The SQLite
runtime suite simulates a week on both platforms with mocked sends and covers
opt-out, stale content, changing weekly selections, concurrent claims,
legacy frequency caps, restarts and exact daily expiry. Test hardware receipt
and opening the intended deal separately on production-capable devices.
