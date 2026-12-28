# Instagram Vienna Food Offers

Apify Actor that crawls Instagram account pages and hashtag pages, opens candidate post URLs, and returns only offers that meet all of the following criteria.

- focus on **food and drinks**
- **free offers**, **BOGO / 1+1**, or concrete discounts (percentage, promo price, code, happy hour)
- clear **Vienna** relevance
- deal is **currently valid**
- every output item includes the **direct Instagram post URL**

## Targeted runs

Pass public post URLs in `seedPostUrls` and set both `seedAccounts` and `seedHashtags` to empty arrays for a direct-only run. With direct post targets, omitted source lists remain empty. With no targets, omitted lists use the default accounts and hashtags. The Actor checks direct posts first, without adding the supplied login cookies. The `SUMMARY` record reports queued and inspected posts, sources and rejection counts.

## What it returns

Each dataset item includes the following fields.

- `postUrl`
- `postPublishedAt`
- `postPublishedAtSource` (the real Instagram metadata field used)
- `offerKind`
- `venueName`
- `locationText`
- `description`
- `validFrom`
- `validUntil`
- `stillValid`
- `matchedKeywords`

## Validity logic

A dated offer must have started and must still be valid on the current Vienna calendar day. When no end date is given, the post can be at most three days old by default (`maxAgeDaysWithoutExplicitValidity`). The hard age limit is seven days by default (`maxPostAgeDays`). The metadata byline supplies publication evidence only. Offer dates come from the caption.

Expired deals, giveaways, non-food offers, and non-Vienna posts are rejected.

Posts without a real Instagram timestamp are rejected. `scrapedAt` is diagnostic only and is never used as publication time. Each run inspects a bounded candidate window, moves visibly pinned profile posts behind ordinary posts, and then applies the real source timestamp. The importer rotates the full watchlist and merchant registry through deterministic shards.

Only accounts listed in `verifiedViennaAccounts` may use their account identity as Vienna evidence. Unverified registry leads must contain a Vienna geotag, address, postcode, or explicit post signal.

## Notes

- After changes reach `main`, `.github/workflows/deploy-apify-instagram-actor.yml` tests the Actor and creates a source ZIP. With a separate `APIFY_DEPLOY_TOKEN`, it also deploys to `APIFY_INSTAGRAM_VIENNA_ACTOR_ID`. The collector token stays scoped to collection. Without deploy credentials, import the ZIP into the matching version in Apify Console, build and verify the `latest` tag.
- Instagram is much more reliable with a logged-in session. If anonymous crawling gets blocked, provide `cookieString` or `sessionId`.
- The Actor uses `PlaywrightCrawler` with the Apify SDK and Crawlee, following the official Apify Actor structure and input schema format.
  - [Apify SDK docs](https://docs.apify.com/sdk/)
  - [actor.json docs](https://docs.apify.com/platform/actors/development/actor-definition/actor-json)
  - [input schema docs](https://docs.apify.com/actors/development/input-schema)
