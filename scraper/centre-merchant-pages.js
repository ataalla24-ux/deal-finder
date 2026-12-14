import { canonicalOfferUrl, merchantPageDueAt } from './merchant-offer-discovery.js';
import { merchantBenefitKind, merchantCoverageWebsite } from './vienna-merchant-discovery.js';

export const siteHost = url => new URL(url).hostname.replace(/^www\./, '');
const pathKey = url => siteHost(url) + new URL(url).pathname.replace(/\/$/, '');

// Don't treat a slash or www alias, or a switch from homepage to offer page,
// as a new page. Honour both caches and the dedicated collector.
export function centrePagePlan(sources, websites, offers, power, now) {
  const occupied = new Set(), homes = new Map(), pages = [], managed = new Set();
  function reserve(raw) {
    const url = merchantCoverageWebsite(raw, 'tracking');
    if (url) occupied.add(pathKey(url));
  }
  for (const source of power.sources || []) {
    reserve(source.url);
    for (const page of source.pages || []) reserve(page.url);
    for (const [url, pause] of Object.entries(source.pageCooldowns || {})) {
      if (Date.parse(pause.nextRetryAt) > +now) reserve(url);
    }
  }
  for (const [state, homepage] of [[websites, true], [offers, false]]) {
    for (const [url, row] of Object.entries(state)) {
      if (merchantPageDueAt(row, homepage, now) > +now || Date.parse(row.retryAt) > +now) reserve(url);
    }
  }
  for (const centre of sources) {
    const { website, name, kind, offerUrl } = centre;
    const merchant = { name, website, sourceUrl: website };
    managed.add(pathKey(website));
    if (!occupied.has(pathKey(website))) homes.set(website, centre);
    const urls = new Set(offerUrl ? [offerUrl] : []);
    const proof = websites[website]?.coverageLinkEvidence;
    if (kind === 'food' && websites[website]?.status === 'ok' && proof?.pageUrl === website
      && proof.basis === 'same-merchant-host-response' && Array.isArray(proof.offerUrls)
      && Date.parse(proof.observedAt) >= +now - 45 * 86400000 && Date.parse(proof.observedAt) <= +now) {
      for (const raw of proof.offerUrls.slice(0, 10)) urls.add(raw);
    }
    for (const url of urls) {
      if (!url || merchantCoverageWebsite(url) !== url || new URL(url).origin !== new URL(website).origin
        || pathKey(url) === pathKey(website) || (kind === 'food' && canonicalOfferUrl(url, website) !== url)) continue;
      managed.add(pathKey(url));
      if (occupied.has(pathKey(url))) continue;
      const benefitKind = merchantBenefitKind(url);
      pages.push({ url, merchant, centre, ...(benefitKind ? { benefitKind } : {}) });
      occupied.add(pathKey(url));
    }
  }
  // The directory may have the same URL with a different spelling. Only the
  // pinned task may schedule these paths, even when it is on cooldown.
  return { homes, pages, managedPath: url => managed.has(pathKey(url)) };
}

export function centrePageReport(sources, tasks, websites, offers, now) {
  const rows = tasks.filter(task => task.centre).map(({ centre, merchant, url }) => {
    const row = (merchant ? offers : websites)[url];
    return { name: centre.name, kind: centre.kind, centres: centre.centres, url, status: row.status,
      candidates: [...(row.deals || row.homepageDeals || []), ...(row.retailDeals || [])]
        .filter(deal => deal.evidence?.checkedAt === now.toISOString()).length,
      retailHints: row.retailHints || 0,
      retailReview: (row.retailReview || []).filter(hint => hint.checkedAt === now.toISOString()) };
  });
  const coverage = {};
  for (const key of ['donauzentrum', 'scs']) {
    const matches = row => row.centres.includes(key);
    const group = sources.filter(matches), selected = rows.filter(matches);
    coverage[key] = { restaurants: group.filter(row => row.kind === 'food').length,
      stores: group.filter(row => row.kind === 'retail').length, attempted: selected.length,
      successful: selected.filter(row => row.status === 'ok').length };
  }
  return { coverage, rows };
}
