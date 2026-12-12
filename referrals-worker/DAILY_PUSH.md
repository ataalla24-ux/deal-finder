# Deal notifications

The existing Cloudflare schedule wakes the private DailyDealPush Durable Object.
Vienna local time controls dispatch, including both daylight-saving transitions.
No new scheduler, API key, paid generation or broadcast endpoint is required.

## Consent and routing

| Client and choice | Eligible plans | Window in Vienna | Content |
| --- | --- | --- | --- |
| Policy 4, explicit marketing consent 3 | Free, Pro, Plus | Daily 09:00–10:00 | Up to one daily tip, including an eligible Pro daily deal |
| Policy 3 or 4, marketing consent 2 | Free, Pro, Plus | Wed and Sun 18:00–19:00 | Weekly selection, discoveries or recap |
| Policy 3 or 4, marketing consent 1 | Free | Wed and Sun 18:00–19:00 | Existing digest choice |
| Policy 2, marketing consent 1 | Free | Mon, Wed and Fri 09:00–10:00 | Legacy marketing tip |
| Pro daily enabled, outside the daily tips cohort | Pro, Plus | Daily 09:00–10:00 | Only the published deal of the day |

The native apps send their current choice on registration. An OS permission
alone never enables marketing. Daily tips require policy 4, marketingEnabled,
marketingConsentVersion 3 and a valid marketingConsentAt timestamp in ms.
Existing choices retain their frequency. An older client cannot receive
daily_tip. The Pro switch remains independent of the marketing setting.
Both morning paths share one installation and calendar day claim. An actual
or uncertain morning send blocks the evening slot. Two digest or one-time
concert sends since Monday also block an evening send. Saved deal reminders,
trial reminders, email and referral events have separate controls.

## Editorial selection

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
the exact dealId, Vienna day and an expiresAt value in milliseconds ending at
10:00 Vienna. Existing apps require an update to offer the daily choice.

## Verification

Run `node --test referrals-worker/test/*.test.js` and `npm test` in
`merchant-worker` (the first command runs at repository root). The SQLite
runtime suite simulates a week on both platforms with mocked sends and covers
opt-out, stale content, changing weekly selections, concurrent claims,
legacy frequency caps, restarts and exact daily expiry. Test hardware receipt
and opening the intended deal separately on production-capable devices.
