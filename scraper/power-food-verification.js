import { load } from "cheerio";
import { isDeepStrictEqual } from "node:util";
import { POWER_FOOD_SOURCES, isAllowedFoodUrl } from "./power-food-sources.js";
import { extractFoodOffers, foodText } from "./power-food-extraction.js";
import { fetchRenderedPowerPage, renderedPowerTarget } from './power-food-render.js';
import { sourceHttpError } from "./source-http-policy.js";
import { extractCouponMediaOffers } from './official-coupon-media.js';
import { parseExpiryShape } from './expiry-utils.js';

// Transport provenance stays local to the verifier, separate from caller-owned
// evidence timestamps and serialized caches. One run may share its page read.
const currentFetches = new WeakMap();

function sameCurrentLandingPage(url, source) {
  try { return new URL(url).href === new URL(source.url).href; } catch { return false; }
}

function preservesKnownPeriod(deal, extracted, now) {
  const same = (field, value) => !value || (/T\d{2}:\d{2}/.test(String(value))
    ? value === extracted[field] : String(value).slice(0, 10) === String(extracted[field] || '').slice(0, 10));
  if (['validOn', 'validFrom', 'validUntil'].some(field => !same(field, deal[field]))) return false;
  if (['validFrom', 'validUntil'].some(field => !same(field, deal.evidence?.offerTiming?.[field]))) return false;
  for (const literal of [deal.expires, deal.expiresOriginal, deal.expiryDisplayText, deal.end_date, deal.validity_date]) {
    if (!literal) continue;
    if (/T\d{2}:\d{2}/.test(String(literal)) && literal !== extracted.expires) return false;
    const shape = parseExpiryShape(literal, { now });
    if (['validOn', 'validFrom', 'validUntil'].some(field => !same(field, shape[field]))) return false;
  }
  return true;
}

function currentOfferVerification(deal, match, source, response, transport, now) {
  if (source.currentOffers !== true || deal.evidence?.media || response.status !== 200
    || !sameCurrentLandingPage(deal.url, source) || !sameCurrentLandingPage(response.finalUrl, source)
    || transport?.response !== response || transport?.checkedAt !== now.toISOString()
    || transport?.requestedUrl !== deal.url || match.id !== deal.id
    || !preservesKnownPeriod(deal, match, now)) return undefined;
  // Inactive templates cannot turn an old campaign into a current offer merely
  // because their unchanged text is still present in the downloaded HTML.
  const $ = load(response.html);
  $('template,[hidden],[aria-hidden="true"]').remove();
  $('[style]').filter((_, node) => /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(node).attr('style'))).remove();
  const visible = extractFoodOffers($.html(), source, { now, pageUrl: response.finalUrl }).deals
    .some(row => row.id === match.id && row.description === match.description
      && row.evidence.contentHash === match.evidence.contentHash);
  if (!visible) return undefined;
  return { method: 'current-official-landing-page-v1', checkedAt: now.toISOString(),
    sourceUrl: deal.url, finalUrl: response.finalUrl, offerId: match.id,
    contentHash: match.evidence.contentHash };
}

// Location participation was independently checked at both restaurants on
// 29 Dec. Use it only with a fresh visible match of the exact official card.
// See reviews/map-chain-rules.json for both local campaign pages. Never copy
// an address from the caller or generalize the Family drinks rule.
function reviewedRestaurantLocations(match, deal, response, transport, now) {
  if (deal.id !== match.id || deal.evidence?.media || response.status !== 200 || response.finalUrl !== match.url
    || transport?.response !== response || transport.checkedAt !== now.toISOString()
    || transport.requestedUrl !== match.url || deal.url !== match.url || !preservesKnownPeriod(deal, match, now)
    || match.evidence?.contentHash !== '0d33fe11afafec6997b029bd8ed1f696051cff360c59f10c0235475e8b2d588d'
    || match.id !== 'power-food-9e109bce4885' || match.brand !== 'IKEA' || match.source !== 'IKEA Food'
    || match.title !== 'IKEA Family Angebot: Gratis Kindermenü*' || match.url !== 'https://www.ikea.com/at/de/food/'
    || match.type !== 'rabatt' || match.category !== 'essen' || match.validOn || match.distance !== 'Ort prüfen'
    || match.validFrom !== '2026-12-18' || match.validUntil !== '2027-01-09'
    || now < new Date('2026-12-29T18:15:40Z') || now >= new Date('2027-01-09T23:00:00Z')) return match;
  // The detailed legal text is collapsed on the live page. In addition
  // require the complete visible campaign paragraph. This location-only
  // evidence never substitutes for general freshness or age verification.
  const $ = load(response.html);
  $('template,script,style,noscript,[hidden],[aria-hidden="true"]').remove();
  $('[style]').filter((_, node) => /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(node).attr('style'))).remove();
  const heading = $('main section h2').filter((_, node) => $(node).text().trim() === match.title);
  if (heading.length !== 1 || heading.next('p').text().replace(/\s+/g,' ').trim() !==
    'Als IKEA Family Mitglied genießt du unser Angebot: Vom 18.12.2026 bis 09.01.2027 erhält 1 Kind (bis 12 Jahre) einen Kinderteller gratis, wenn du im schwedischen Restaurant ein warmes Hauptgericht ab € 4,99 konsumierst') return match;
  return { ...match, distance: 'Schwedische Restaurants bei IKEA Wien Nord und IKEA Wien Westbahnhof' };
}

function couponTitleMatches(extracted, displayed) {
  const normalize = value => String(value).normalize('NFC').toLowerCase()
    .replace(/ß/g, 'ss').replace(/\s+/g, ' ').trim();
  const original = normalize(extracted);
  const current = normalize(displayed);
  if (original === current) return true;
  // Permit only this lossless editorial inversion, not arbitrary paraphrases
  // or a caller's claim that its title has already been verified.
  const discount = original.match(/^(.+): (mehr als \d{1,2} % rabatt)$/);
  return Boolean(discount && current === `${discount[2]} auf ${discount[1]}`);
}

// Prices were read from the printed cards (superscript cents cannot be
// inferred from OCR). Bind each short caption to the reviewed form edit and
// the corresponding card in reviews/nordsee-coupon-cards-20261216.json.
// Neither the extractor nor any other edition inherits these display titles.
const nordseeDisplays = new Map([
  ['power-food-a1c53c99149a', {
    index: 0, editedAt: '2026-12-29T17:36:26.843Z',
    title: 'Alaska-Seelachs-Menü mit Dessert für 12,49 €',
    contentHash: 'b56363c708630b941ab2b07cb95115764afdc7adfd1ac571a4d04933942e84ef',
    cardSha256: 'dc522e9d37166d20545ad2ec8aa9f3f3ee29fda46b099979b1e1e6197c109880',
    pixelSha256: '3365469b7667607924358446b3c79b3ef916cfe72f11ffd653097f8cdf9e7b3b',
  }],
  ['power-food-eb92b00f8af5', {
    index: 13, editedAt: '2026-12-29T17:37:00.932Z',
    title: 'Superfang für zwei mit einem Softdrink für 17,99 €',
    contentHash: '94c8b640553744fd5d0cede1cf9b5738998fb3d1f1d426921567ef2c304ed791',
    cardSha256: 'f096c8e48c50dc703baf0651b10151d4c182d3ff8d4cfaf970128b25007209e8',
    pixelSha256: '2cecdefab99e6da5c7f01bda0f4647442a39c26950dbce59c6d48771d9aacbf0',
  }],
]);

function reviewedCouponDisplay(deal, extracted, source, now) {
  const display = nordseeDisplays.get(deal.id);
  const lifecycle = deal.pipelineLifecycle;
  const publishedAt = Date.parse(lifecycle?.publishedAt);
  // Publication advances the stage without changing the last editorial edit.
  // A new photo awaiting a reaction or a later edit is never an approval.
  const reviewed = lifecycle?.manualDecision === 'approved' && (
    (lifecycle.stage === 'manually-approved' && !lifecycle.publishedAt)
    || (lifecycle.stage === 'published' && publishedAt >= Date.parse(deal.slackEditedAt)
      && publishedAt >= Date.parse(lifecycle.manualDecisionAt) && publishedAt <= now.getTime()));
  if (!display || source.couponMedia !== 'nordsee-at-v1' || deal.title !== display.title
    || deal.editedInSlack !== true || deal.slackEditedAt !== display.editedAt
    || deal.slackFormEditTs !== String(Date.parse(display.editedAt) / 1000)
    || !Array.isArray(deal.slackEditedFields) || !deal.slackEditedFields.includes('title')
    || deal.lastSlackEditTs || deal.liveEditedAt || deal.liveEditedFields?.length
    || !reviewed || now.getTime() < Date.parse(display.editedAt)
    || deal.validUntil !== '2027-01-05' || deal.validOn || deal.validFrom || deal.expiryKind !== 'end'
    || deal.expires !== deal.validUntil || deal.expiresOriginal !== deal.validUntil
    || deal.expiryDisplayText !== 'bis 05.01.2027' || deal.validityText !== deal.expiryDisplayText
    || !preservesKnownPeriod(deal, extracted, now)) return;
  for (const row of [deal, extracted]) {
    const proof = row.evidence;
    const media = proof?.media;
    if (row.id !== deal.id || row.source !== source.name || row.brand !== source.name || row.url !== source.url
      || row.type !== 'rabatt' || row.category !== 'essen' || row.validUntil !== deal.validUntil
      || proof?.extractionMethod !== 'official-reviewed-coupon-card' || proof.source !== 'official-merchant-page'
      || proof.merchantSourceKey !== source.name || proof.sourceUrl !== source.url
      || proof.contentHash !== display.contentHash || proof.textSample !== extracted.description
      || media?.kind !== 'pdf' || media.url !== source.url + '/pdf' || media.index !== display.index
      || media.cardSha256 !== display.cardSha256 || media.review?.pixelSha256 !== display.pixelSha256) return;
  }
  if (!isDeepStrictEqual(deal.evidence.media.review, extracted.evidence.media.review)
    || !isDeepStrictEqual(deal.evidence.offerTiming, extracted.evidence.offerTiming)) return;
  return { title: display.title, sourceTitle: extracted.title, cardSha256: display.cardSha256 };
}

function reviewedKfcTitleMatches(extracted, deal, source) {
  // The queued legacy editor shortened this one source caption. Preserve the
  // separate description/brand/hash checks; this grants no date or venue proof.
  return source.name === 'KFC' && deal.url === 'https://kfc.co.at/'
    && deal.id === 'power-food-73cf88790a2d' && extracted.id === deal.id
    && extracted.title === 'Unser Preiskracher: Crispy Cheese Burger mit Käse, Gurkerl und Ketchup um 1,70 Euro'
    && deal.title === 'Crispy Cheese Burger für 1,70 Euro'
    && extracted.evidence.contentHash === 'fbcfc52691ccdb4bed424b086cb6b1830d52aabdd0bba3da2e31b75b4631576b';
}

export async function fetchOfficialFoodPage(url, source, { powerScan = false, checkRedirect } = {}) {
  // Check every redirect before requesting it; a merchant must not redirect
  // this evidence verifier to an arbitrary host or a non-Austrian market.
  // Mussty's dynamic lunch page occasionally needs more than eight seconds.
  // Trade a redirect slot for that first response, reducing the aggregate
  // allowance from 4 × 8 s to 12 + 8 + 8 s. Never retry a failed request.
  const lunch = source.name === 'Mussty' && url === source.url && url === 'https://www.mussty.at/spezialangebot/';
  // Slow landing pages can use a portion of the redirect budget. Keep the
  // same four-request, 32 s ceiling, no retry and no change to verification.
  const slowLanding = powerScan && url === source.url && !lunch;
  const deadline = performance.now() + 32000;
  for (let hop = 0; hop < (lunch ? 3 : 4); hop++) {
    if (!isAllowedFoodUrl(url, source))
      throw new Error("Untrusted official-food URL");
    if (hop > 0) checkRedirect?.(url);
    const perHop = (lunch || slowLanding) && hop === 0 ? 12000 : 8000;
    const timeoutMs = slowLanding ? Math.min(perHop, Math.floor(deadline - performance.now())) : perHop;
    if (timeoutMs <= 0) throw new DOMException('Food request budget exhausted', 'TimeoutError');
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "user-agent": "FreeFinder/1.0 (+https://freefinder.at)",
        "accept-language": "de-AT,de;q=0.9",
      },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) throw new Error("Missing redirect location");
      url = new URL(location, url).href;
      continue;
    }
    if (!response.ok) {
      const error = sourceHttpError(response.status, response.headers.get("retry-after"));
      await response.body?.cancel().catch(() => {});
      throw error;
    }
    if (!/html/i.test(response.headers.get("content-type") || ""))
      throw new Error("Not HTML");
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 2500000) {
        await reader.cancel();
        throw new Error("HTML limit");
      }
      chunks.push(value);
    }
    return { html: Buffer.concat(chunks).toString("utf8"), finalUrl: url, status: response.status };
  }
  throw new Error("Redirect limit");
}

// The same page also contains a generic FAQ and several more expensive
// menus. Only the canonical freshly extracted Small card is eligible. Keep
// branch participation and the end date unknown for normal human review.
function matchesRenderedSmall(deal, match, response, now) {
  if (deal.id !== match.id || deal.type !== match.type || deal.url !== match.url
    || deal.evidence?.source !== 'official-merchant-page' || deal.evidence.sourceUrl !== match.url
    || deal.evidence.merchantSourceKey !== match.source || deal.evidence.media
    || !preservesKnownPeriod(deal, match, now)) return false;
  const visible = foodText(response.visibleText);
  const section = /King Deal Small\s*[–-]\s*(.+?) King Deal Regular/i.exec(match.description)?.[1];
  const prices = value => value?.match(/\d+(?:[,.]\d{1,2})?\s*€/g)?.map(p=>p.replace(/\s/g,''));
  const titlePrices = prices(match.title), sectionPrices = prices(section);
  return titlePrices?.length === 1 && sectionPrices?.length === 2
    && sectionPrices.every(price=>price===titlePrices[0]) && section.includes(match.title)
    && visible.replace(/\s/g,'').includes(match.description.replace(/\s/g,''))
    && visible.includes('Die Verfügbarkeit kann je nach Restaurant und Aktionszeitraum variieren.');
}

export async function verifyOfficialFoodDeal(deal, options = {}) {
  if (deal.originSource !== "power-official-food") return null;
  const source = POWER_FOOD_SOURCES.find(
    (s) =>
      (s.name === deal.source || s.name === deal.evidence?.merchantSourceKey) &&
      isAllowedFoodUrl(deal.url, s),
  );
  if (!source) return { ok: false, reason: "untrusted-merchant" };
  if (deal.evidence?.media && source.couponMedia !== 'moemax-reviewed-v1' && !options.couponMedia?.readAsset && process.env.COUPON_TOOLS_AVAILABLE === '0')
    return { ok: false, deferred: true, reason: 'coupon-tools-unavailable' };
  const cache = options.cache || new Map();
  const now = options.now || new Date();
  const rendered = renderedPowerTarget(deal.url, source);
  const key = source.name + "|" + deal.url;
  if (!currentFetches.has(cache)) currentFetches.set(cache, new Map());
  const fetches = currentFetches.get(cache);
  if (!cache.has(key))
    cache.set(
      key,
      (options.fetchPage || (rendered ? fetchRenderedPowerPage : fetchOfficialFoodPage))(deal.url, source).then(response => {
        fetches.set(key, { response, requestedUrl: deal.url, checkedAt: now.toISOString() });
        return response;
      }).catch(
        (error) => ({ error: error.message }),
      ),
    );
  const response = await cache.get(key);
  if (response.error) return { ok: false, reason: "source-unavailable" };
  if (rendered && (response.status !== 200 || response.finalUrl !== deal.url || response.truncated
      || !response.browserFallback || fetches.get(key)?.response !== response
      || fetches.get(key).checkedAt !== now.toISOString()))
    return { ok:false, reason:'browser-render-incomplete' };
  let parsed = extractFoodOffers(response.html, source, {
    now,
    pageUrl: response.finalUrl || deal.url,
  });
  let currentMedia = false;
  if (deal.evidence?.media) {
    const mediaKey = key + '|media|' + deal.evidence.media.url;
    if (!cache.has(mediaKey)) cache.set(mediaKey, extractCouponMediaOffers(response.html,source,{
      now, pageUrl:response.finalUrl || deal.url,assetUrl:deal.evidence.media.url,
      ...(options.couponMedia || {}),
    }).then(result => {
      fetches.set(mediaKey, { result, response, checkedAt: now.toISOString() });
      return result;
    }));
    parsed = await cache.get(mediaKey);
    const page = fetches.get(key);
    const media = fetches.get(mediaKey);
    currentMedia = response.status === 200 && response.finalUrl === source.url
      && page?.response === response && page.checkedAt === now.toISOString()
      && media?.result === parsed && media.response === response && media.checkedAt === page.checkedAt;
    const deferred = parsed.assets?.find(asset => asset.status === 'deferred');
    if (deferred) return { ok: false, deferred: true, reason: deferred.error };
  }
  // Re-extract from the current official page. A caller-supplied hash or
  // freshly stamped crawler date alone can never relax freshness checks.
  const displayCard = currentMedia && nordseeDisplays.has(deal.id) && parsed.deals.find(row => row.id === deal.id);
  const couponDisplay = displayCard && reviewedCouponDisplay(deal, displayCard, source, now);
  const match = parsed.deals.find(
    (d) =>
      d.description === deal.description &&
      d.brand === deal.brand &&
      d.evidence.contentHash === deal.evidence?.contentHash &&
      (!deal.evidence?.media || /^[a-f0-9]{64}$/.test(deal.evidence.media.cardSha256 || '')
        && d.evidence.media?.cardSha256 === deal.evidence.media.cardSha256
        && d.evidence.media?.index === deal.evidence.media.index
        // The generated PDF has a new CreationDate on every download. Compare
        // the freshly extracted coupon bytes, not only its container metadata.
        && (deal.evidence.media.kind === 'pdf' || d.evidence.media?.sha256 === deal.evidence.media.sha256)) &&
      (deal.evidence?.media ? couponTitleMatches(d.title, deal.title)
        || (couponDisplay && d === displayCard)
        : d.title === deal.title || reviewedKfcTitleMatches(d, deal, source)),
  );
  if (match && source.cashbackCampaigns && (match.id !== deal.id || response.finalUrl !== deal.url || response.status !== 200))
    return { ok: false, reason: 'cashback-campaign-mismatch' };
  if (!match || (rendered && !matchesRenderedSmall(deal, match, response, now)))
    return { ok: false, reason: "offer-not-on-current-page" };
  const timing = match.evidence.offerTiming;
  const current =
    source.currentOffers || Boolean(timing.validUntil || timing.recurring || (source.cashbackCampaigns && timing.kind === 'ongoing'));
  let viennaBranchEvidence = "";
  const vapianoPasta = source.name === 'Vapiano' && match.evidence.extractionMethod === 'official-campaign-terms';
  if ((source.currentOffers || vapianoPasta) && source.branchEvidenceUrl) {
    const locationKey = source.name + "|" + source.branchEvidenceUrl;
    if (!cache.has(locationKey))
      cache.set(
        locationKey,
        (options.fetchPage || fetchOfficialFoodPage)(
          source.branchEvidenceUrl,
          source,
        ).catch((error) => ({ error: error.message })),
      );
    const locationResponse = await cache.get(locationKey);
    if (
      !locationResponse.error &&
      isAllowedFoodUrl(
        locationResponse.finalUrl || source.branchEvidenceUrl,
        source,
      )
    ) {
      const $ = load(locationResponse.html);
      $("script,style,noscript").remove();
      if (vapianoPasta) {
        $('template,[hidden],[aria-hidden="true"]').remove();
        $('[style]').filter((_, el) => /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(el).attr('style'))).remove();
        if (locationResponse.status === 200 && locationResponse.finalUrl === source.branchEvidenceUrl
          && $('main h1').text().trim() === 'Wien Herrengasse') {
          viennaBranchEvidence = $('main p').map((_, el) => $(el).text().trim()).get()
            .find(line => /^Herrengasse 6[-–]8, 1010 Wien, Österreich$/.test(line)) || '';
        }
      } else {
        viennaBranchEvidence = $("body").text().replace(/\s+/g, " ").match(
          /.{0,50}\b1(?:0[1-9]|1[0-9]|2[0-3])0\s+Wien\b.{0,60}|Filialen.{0,60}\bWien\b.{0,60}/i,
        )?.[0] || "";
      }
    }
  }
  const proof = currentOfferVerification(deal, match, source, response, fetches.get(key), now);
  return {
    ok: true,
    current,
    currentOfferVerification: proof,
    deal: reviewedRestaurantLocations(match, deal, response, fetches.get(key), now),
    ...(couponDisplay ? { couponDisplay } : {}),
    viennaBranchEvidence,
    branchEvidenceUrl: source.branchEvidenceUrl || "",
  };
}
