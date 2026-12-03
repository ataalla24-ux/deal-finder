# Vienna official deals · independent review lane

A separate report-only collector. It does not import, modify or invoke the
production scrapers, does not submit offers, does not send Slack messages, and
does not write any feed, map, review or approval state. No API credentials, AI
model, social login or paid discovery provider are used.

## Run

Install the repository's existing locked dependencies with `npm ci`.
Then run from the repository:

```sh
node --test experiments/vienna-official-deals-v2/test.mjs
node experiments/vienna-official-deals-v2/run.mjs --out /tmp/ff-vienna-deals.json
```

The output path must not already exist. Use `--known path.json` for another
explicitly approved comparison set. The default compares the checked-out
public feed and shared pending snapshot. It does not read the private Community
queue. A comparison is not proof of global novelty. Recheck the branch and
expiry before approving a candidate.

## Lanes and safeguards

- Vienna Advantage Club: sample the public gastronomy directory, then extract
  the concrete benefit, membership requirements, redemption and Vienna address
  from each detail page. The directory can include other categories; they are
  filtered again at the detail level.
- Donau Zentrum: read public restaurant pages and exact official offer detail
  links; the seeded offer pages cover the cases where the general offers page
  does not expose a server-rendered listing. No access to private endpoints.
- Merchant-direct: begin with the source-specific IKEA Wien Nord Friday Bistro
  offer. Confirm the named location, item, price wording and recurring window
  together; unknown formats remain out. This adapter does not infer a campaign
  end and is not a general IKEA site crawler.

Exact verified dates are kept in Europe/Vienna date semantics. Seasonal offers
without adequate explicit dates stay in `held`; an official listing with no
public expiry is labelled accordingly. Percent, 1+1, fixed-price and free
benefits are ranked separately. Different districts do not become duplicates
merely because their headlines match. Exact URLs and conservative cross-source
similarity are reported separately from successful prospects. These are review
candidates, not approval or entitlement.

Only narrowly allowlisted HTTPS pages are fetched. The run reads robots
directives and stops a host on a challenge or explicit access/rate response.
Redirects are not followed. Maximum 32 requests, serial pacing, bounded body
and timeout, no automatic network retries. GitHub Actions is manual-only in
this pilot; it emits aggregate metrics, not raw reports or private deal data.
