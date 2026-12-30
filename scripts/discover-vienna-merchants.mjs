import { districtDealCounts } from '../scraper/vienna-district-deals.js';
import { districtContentProblem } from '../scraper/vienna-district-evidence.js';
import { districtWebsites, districtReport, districtSupply } from '../scraper/vienna-district-rotation.js';
import { mapDeclaration,readMapPage,currentRobots } from '../scraper/vienna-yield-map-state.js';
import { linkReceipt } from '../scraper/vienna-yield-links.js';
import { viennaYieldOutcomes } from '../scraper/vienna-yield-outcomes.js';
import { measureYield } from '../scraper/vienna-yield-study.js';
import { dailyCache } from '../scraper/vienna-daily-cache.js';
import { recoveryMenuUrl } from '../scraper/vienna-recovery-targets.js';
import { cityPages, officialCards } from '../scraper/vienna-official-categories.js';
import { dailyIntake } from '../scraper/vienna-daily-intake.js';
import { dailyPath, mergeDaily, dailyPlan, reserveDaily, finishDaily, stableDeals } from '../scraper/vienna-daily-plan.js';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import robotsParser from 'robots-parser';
import { resolve4 } from 'node:dns/promises';
import { fileURLToPath } from 'node:url';
import { VIENNA_FOOD_QUERY, buildMerchantDirectory, discoveryAccounts, extractMerchantLinks,
  merchantCoverageProfile, merchantCoverageWebsite, merchantWebsite, sameResearchProof, excludedYieldTarget } from '../scraper/vienna-merchant-discovery.js';
import { CURATED_MERCHANT_PAGES, merchantPageObservation, merchantPageDueAt, selectDueMerchantPages, selectMerchantOfferPages, extractMerchantOfferCandidates, currentMerchantCandidates, merchantOfferHostPaused } from '../scraper/merchant-offer-discovery.js';
import { sourceHttpError } from '../scraper/source-http-policy.js';
import { merchantFailureRecovery } from '../scraper/merchant-source-recovery.js';
import { githubRunProvenance } from '../scraper/pipeline-run-report-utils.js';
import { centreSources } from '../scraper/centre-merchant-catalog.js';
import { centrePagePlan, centrePageReport, siteHost } from '../scraper/centre-merchant-pages.js';
import { extractCentreRetailCards } from '../scraper/centre-retail-cards.js';
import { lookupChecks, inspected, checkFailure, saveChecks } from '../scraper/vienna-search-checks.js';
import { clockDay } from '../scraper/vienna-search-plan.js';
import { districtRotation, markDirectoryChanges, matchesMerchantPage, readResearchInputs,
  researchLocations, siteRestrictions } from '../scraper/vienna-location-research.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const userAgent = 'FreeFinder-source-discovery/1.0 (+https://freefinder.at)';
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(path.join(root, file))); } catch { return fallback; } };
const writeJson = (file, data) => {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target + '.tmp', JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(target + '.tmp', target);
};

export function publicIPv4(address) {
  const p = address.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a,b] = p;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && [0,168].includes(b) || a === 100 && b >= 64 && b <= 127 || a === 198 && [18,19,51].includes(b) || a === 203 && b === 0);
}

// Explain a rejected redirect without retaining the destination in the receipt.
function redirectError(from, destination) {
  try {
    const source = new URL(from), target = new URL(destination);
    if (source.origin !== target.origin) {
      const www = source.protocol === target.protocol && source.port === target.port
        && coverageHostname(source) === coverageHostname(target);
      return new Error(www ? 'WWW redirect deferred' : 'Cross-origin offer redirect deferred');
    }
    return new Error('Redirect path deferred');
  } catch { return new Error('Merchant redirect policy deferred'); }
}

// Pin a public DNS result for the connection; validate each redirect separately.
export async function fetchMerchantPage(value, hops = 0, allowedOrigin = '', allowedPath = () => true, validators = {}, asPdf = false, xml = false, checkStorage) {
  checkStorage?.();
  const normalized = merchantWebsite(value);
  if (!normalized || hops > 3 || /(^|\.)westfield\./i.test(new URL(normalized).hostname))
    throw new Error(hops > 3 ? 'Redirect limit deferred' : 'Blocked URL');
  const url = new URL(normalized);
  if (allowedOrigin && url.origin !== allowedOrigin) throw redirectError(allowedOrigin, url);
  if (!allowedPath(url.href)) throw new Error(hops ? 'Redirect path deferred' : 'Robots redirect policy deferred');
  const addresses = await Promise.race([resolve4(url.hostname), new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('DNS timeout')), 5000); timer.unref(); })]);
  if (!addresses.length || !addresses.every(publicIPv4)) throw new Error('Non-public destination');
  checkStorage?.();
  const response = await new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { ...validators, 'user-agent': userAgent, 'accept': asPdf?'application/pdf':xml?'application/xml,text/xml':'text/html,text/plain', 'accept-encoding': 'identity' },
      lookup: (host, options, callback) => options?.all ? callback(null, [{ address: addresses[0], family: 4 }]) : callback(null, addresses[0], 4),
    }, res => {
      const chunks = []; let size = 0;
      res.on('data', chunk => { size += chunk.length; if (size > (xml?1_048_576:2_500_000)) res.destroy(new Error('Response too large')); else chunks.push(chunk); });
      res.on('error', reject);
      res.on('end', () => {
        const bytes=Buffer.concat(chunks),body=asPdf?bytes:bytes.toString('utf8');
        // Keep the received bytes when UTF-8 conversion would be lossy. Only
        // the private daily intake uses them, never the existing HTML parser.
        resolve({ status: res.statusCode, headers: res.headers, body, url: url.href,
          ...(!asPdf && (body.includes('\ufffd') || /application\/pdf/i.test(res.headers['content-type']||'')) && {rawBody:bytes}) });
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Request timeout')), 8000);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
  });
  if ([301,302,303,307,308].includes(response.status)) {
    if (response.headers['retry-after']) return response;
    if (!response.headers.location) throw new Error('Redirect policy deferred');
    const next=new URL(response.headers.location,url);
    if(!hops && allowedOrigin && next.origin!==allowedOrigin && [301,308].includes(response.status)
      && !url.search && !url.hash && !next.username && !next.password && !next.port
      && next.protocol==='https:' && next.pathname===url.pathname && !next.search && !next.hash
      && (url.hostname==='www.'+next.hostname || next.hostname==='www.'+url.hostname)) {
      // Reject this redirect. Retain one bit about an exact permanent www
      // change, never its raw Location or a license to follow it.
      throw Object.assign(redirectError(url,next),{permanentWww:true});
    }
    return fetchMerchantPage(next.href, hops + 1, allowedOrigin, allowedPath,{},asPdf,xml,checkStorage);
  }
  return response;
}

export function robotsAllowsDiscovery(text, url = 'https://example.com/') {
  return robotsParser(new URL('/robots.txt', url).href, text).isAllowed(url, userAgent) === true;
}

const coverageHostname = value => new URL(value).hostname.replace(/^www\./, '');

function safeCoveragePage(requested, redirected) {
  const initial = merchantCoverageWebsite(requested), final = merchantCoverageWebsite(redirected);
  return initial && final && coverageHostname(initial) === coverageHostname(final) ? final : '';
}

function boundedLinks(values, limit, normalize) {
  return Array.isArray(values) ? [...new Set(values.slice(0, limit).map(normalize).filter(Boolean))] : [];
}

function coverageClock(value, now) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= +now && new Date(time).toISOString() === value ? value : null;
}

function coverageLinks(links, pageUrl, observedAt, basis) {
  const origin = new URL(pageUrl).origin;
  const handles = boundedLinks(links.handles, 15, value => {
    if (typeof value !== 'string' || !/^[a-z0-9._]{1,30}$/i.test(value)) return '';
    const url = merchantCoverageProfile(`https://www.instagram.com/${value}/`, 'instagram');
    return url ? new URL(url).pathname.split('/')[1] : '';
  });
  const offerUrls = boundedLinks(links.offerUrls, 10, value => {
    const url = merchantCoverageWebsite(value);
    return url && new URL(url).origin === origin ? url : '';
  });
  const socialLinks = Object.fromEntries(['instagram', 'facebook', 'tiktok'].flatMap(platform => {
    const profiles = boundedLinks(links.socialLinks?.[platform], 10, value => merchantCoverageProfile(value, platform));
    return profiles.length ? [[platform, profiles]] : [];
  }));
  const menuUrls=boundedLinks(links.menuUrls,3,u=>recoveryMenuUrl(u,pageUrl));
  return { pageUrl, observedAt, handles, offerUrls, socialLinks, basis, ...(menuUrls.length?{menuUrls}:{}) };
}

function coverageHistory(row, url, now) {
  const initial = merchantCoverageWebsite(url);
  if (!row || !initial) return { lastSuccessfulAt: null, coverageLinkEvidence: undefined };
  const lastSuccessfulAt = coverageClock(Object.hasOwn(row, 'lastSuccessfulAt')
    ? row.lastSuccessfulAt : row.status === 'ok' ? row.checkedAt : null, now);
  if (row.coverageLinkEvidence) {
    const previous = row.coverageLinkEvidence, page = safeCoveragePage(initial, previous.pageUrl);
    const observedAt = coverageClock(previous.observedAt, now);
    if (!page || !observedAt || !lastSuccessfulAt || observedAt > lastSuccessfulAt) {
      return { lastSuccessfulAt: null, coverageLinkEvidence: undefined };
    }
    return { lastSuccessfulAt, coverageLinkEvidence: coverageLinks(previous, page, observedAt,
      previous.basis === 'legacy-homepage-response' ? 'legacy-homepage-response' : 'same-merchant-host-response') };
  }
  return { lastSuccessfulAt, coverageLinkEvidence: lastSuccessfulAt && Array.isArray(row.handles)
    ? coverageLinks(row, initial, lastSuccessfulAt, 'legacy-homepage-response') : undefined };
}

export async function runDiscovery(options = {}) {
  const startTime = Date.now();
  const now = options.now || new Date(startTime);
  const read = options.read || readJson;
  const save = options.save || writeJson;
  const fetchPage = options.fetchPage || fetchMerchantPage;
  const wait = options.wait || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const daily=options.daily;
  const intake=daily?daily.intake:(options.intake||(await import('../scraper/discovery-page-work.js')).openPageIntake('vienna-merchants',{now}));
  let directory = read('reviews/vienna-merchant-directory.json', {});
  if (!daily && (!directory.merchants?.length || Date.parse(directory.generatedAt) < now.getTime() - 7 * 86400000)) {
    const url = 'https://overpass-api.de/api/interpreter?' + new URLSearchParams({ data: VIENNA_FOOD_QUERY });
    const response = await (options.fetchImpl || fetch)(url, { headers: { 'user-agent': userAgent }, signal: AbortSignal.timeout(115000) });
    if (!response.ok) throw new Error(`Overpass HTTP ${response.status}; existing data preserved`);
    directory = markDirectoryChanges(directory, buildMerchantDirectory(await response.json(), now));
    save('reviews/vienna-merchant-directory.json', directory);
  }
  const homepageFile='reviews/vienna-merchant-website-state.json', offerFile='reviews/vienna-merchant-offer-state.json';
  const legacyHomes=read(homepageFile,{}), legacyOffers=read(offerFile,{});
  const state = {...legacyHomes}, offerState = {...legacyOffers};
  const powerReport = read('docs/power-scraper-report.json', {});
  const inputs = {...(options.research ?? readResearchInputs(read))};
  if(daily) {
    inputs.outcomes=viennaYieldOutcomes(read,now);
    inputs.hints ??= read('reviews/vienna-search-hints.json',{});
    inputs.discovery ??= read('docs/vienna-discovery-accounts.json',{});
  }
  if (!options.read && (!Array.isArray(inputs.moderation.blockedUrls) || !Array.isArray(inputs.registry.accounts)))
    throw new Error('Required moderation inputs unavailable');
  const ledger=daily ? daily.ledger : options.read ? read(dailyPath,null)
    : fs.existsSync(path.join(root,dailyPath)) ? JSON.parse(fs.readFileSync(path.join(root,dailyPath))) : null;
  const confirmed=ledger || daily ? mergeDaily(ledger,state,offerState,now) : ()=>true;
  // The legacy files remain the receipts of their own collector. Persisting a
  // merged snapshot here would erase the distinction between the two runs.
  function saveLegacy(task) {
    const records=task.merchant?legacyOffers:legacyHomes;
    records[task.url]=(task.merchant?offerState:state)[task.url];
    save(task.merchant?offerFile:homepageFile,records);
  }
  const rawDirectory=directory;
  const research = researchLocations(directory, inputs, now);
  directory = research.directory;
  // Feed and pins influence ordering only. Like yield feedback, they are
  // local snapshots, not publication dependencies or source permissions.
  try {
    const feed=read('docs/deals.json',null), map=read('docs/deal-map-locations.json',null);
    if(Array.isArray(feed?.deals) && Array.isArray(map?.locations)) {
      const counts=districtDealCounts(feed,map,now);
      inputs.activeDeals=counts.active;
      inputs.strongDeals=counts.strong;
      inputs.supply=districtSupply(counts);
    }
  } catch { /* Missing optional ranking input: keep fair rotation. */ }
  const rotation = districtRotation(directory, now, inputs.supply);
  const rules = siteRestrictions(state, offerState, powerReport, now, inputs.checks);
  const homepageMerchants = new Map();
  const imported = new Map();
  for (const merchant of directory.merchants || []) {
    if (!merchantWebsite(merchant.website || '') || !(Date.parse(merchant.observedAt) >= +now - 45 * 86400000)
      || Date.parse(merchant.observedAt) > +now) continue;
    if (merchant.researchSource) imported.set(merchant.website,merchant);
    const previous = homepageMerchants.get(merchant.website);
    // Shared mall/hotel websites can represent different businesses. Without
    // an unambiguous name keep link discovery, but do not attribute their offers.
    if (!homepageMerchants.has(merchant.website)) homepageMerchants.set(merchant.website, merchant);
    else if (!previous || previous.name.trim().toLowerCase() !== merchant.name.trim().toLowerCase())
      homepageMerchants.set(merchant.website, null);
  }
  const budget = Math.max(0, Math.min(500, Number(process.env.VIENNA_WEBSITE_BUDGET ?? 200) || 0));
  const sources = options.centreSources ?? (options.read ? [] : centreSources());
  let tasks,sites,offerTasks,lookups=[],reservation;
  const completed=[], metrics={conditional:0,identical:0,maps:{...ledger?.sitemaps}};
  if(daily) {
    const plan=dailyPlan({ledger,rawDirectory,directory,homepageMerchants,state,offerState,now,sources,powerReport,inputs,research,confirmed,city:daily.city===true});
    if(daily.preview) return plan;
    if(plan.duplicate) return ledger;
    metrics.robots=currentRobots(ledger,state,offerState);
    tasks=plan.tasks;
    reservation=reserveDaily(ledger,plan,now);
    if(tasks.length) await daily.checkpoint(reservation);
  } else {
    const centrePlan = centrePagePlan(sources, state, offerState, powerReport, now);
    centrePlan.rank = rotation.rank;
    centrePlan.allowPage = (url,merchant) => !excludedYieldTarget(url) && research.allowed(url,merchant) && rules.available(url) && confirmed(url)
      && (!merchant.researchSource || sameResearchProof(merchant, state[merchant.website]));
    const { homes, managedPath } = centrePlan;
    offerTasks = selectMerchantOfferPages(directory, state, offerState, now, budget, powerReport,
      options.curatedPages ?? CURATED_MERCHANT_PAGES, centrePlan);
    const centreHosts = new Set(sources.map(row => siteHost(row.website)));
    const offerHosts = new Set(offerTasks.map(row => siteHost(row.url)));
    const websiteDueAt = url => {
      const row = state[url];
      if (row?.policyVersion !== 2) return 0;
      return merchantPageDueAt(row, true, now);
    };
    const dueSites = [...new Set([...homepageMerchants.keys(), ...homes.keys()])]
      .filter(url => rules.available(url) && confirmed(url))
      .filter(url => !managedPath(url) || homes.has(url))
      .map(url => ({ url, dueAt: websiteDueAt(url), centre: homes.get(url) }))
      .filter(({ url, dueAt }) => dueAt <= +now && !(Date.parse(state[url]?.retryAt) > +now))
      .filter(({ url }) => !merchantOfferHostPaused(url, offerState, now, powerReport)
        && !merchantOfferHostPaused(url, state, now))
      .filter(({ url }) => !offerHosts.has(siteHost(url)))
      .sort((a,b) => a.dueAt - b.dueAt || a.url.localeCompare(b.url));
    const ranked=rotation.rank(dueSites);
    const used=new Set([...offerHosts,...centreHosts]);
    // Keep the entire offer allocation. Research replaces ordinary homepage
    // slots only, with one request per host and the same robots/DNS guards.

    try {
      lookups=lookupChecks({read,owner:options.checkOwner??process.env.VIENNA_CHECK_OWNER,
        directory:rawDirectory,now,rules:{...rules,available:url=>confirmed(url)&&rules.available(url)},used,limit:budget-offerTasks.length,managed:managedPath});
    } catch {
      console.warn('Vienna research data unavailable. No additional venue checks.');
    }
    const researchHosts=new Set(lookups.map(t=>siteHost(t.url)));
    sites = selectDueMerchantPages(ranked.filter(t=>!researchHosts.has(siteHost(t.url))), state, budget - offerTasks.length-lookups.length, true, centreHosts);
    tasks = [...offerTasks,...lookups,...sites.map(({url, centre}) => ({ url, centre, homepageMerchant: homepageMerchants.get(url) }))];
  }
  const homepageCandidatesThisRun = [], offerPageCandidatesThisRun = [];
  let cursor = 0, stopped = false;
  async function worker() {
    while (!stopped && cursor < tasks.length) {
      if(daily && intake && !intake.canStart())return;
      if(daily && !options.now && (Date.now()-startTime>14*60000 || clockDay(new Date())!==clockDay(now))) return;
      const task = tasks[cursor++];
      const { url } = task;
      const supplement = task.merchant ? task.merchant.researchSource && task.merchant : imported.get(url);
      const pinned = task.cityPage || task.sitemap || task.linkPath || task.lookup || task.centre || task.pinnedFood || supplement || task.route;
      const clock=()=>daily && !options.now ? new Date() : now;
      daily?.start?.(task,clock());
      const httpError=response=>Object.assign(sourceHttpError(response.status,response.headers?.['retry-after'],clock()),
        {hostWait:Boolean(response.headers?.['retry-after'])});
      const targetState = task.sitemap ? metrics.maps : task.merchant ? offerState : state;
      const previous = targetState[url];
      const previousCoverage = coverageHistory(previous, url, now);
      let failurePhase='robots';
      let observation;
      try {
        if(task.lookup && !options.now && clockDay(new Date())!==clockDay(now)) continue;
        const robotsUrl = new URL('/robots.txt', url).href;
        const robots = pinned || daily
          ? await fetchPage(robotsUrl, 0, new URL(url).origin, value => value === robotsUrl,{},false,false,intake?.check)
          : await fetchPage(robotsUrl);
        if (![200,404].includes(robots.status) || robots.headers?.['retry-after'])
          throw httpError(robots);
        if (daily && (robots.url!==robotsUrl || (robots.status===200 && /<html|<!doctype html/i.test(robots.body))))
          throw robots.url!==robotsUrl ? redirectError(robotsUrl,robots.url) : new Error('Robots HTML deferred');
        if(daily) {
          const policy=robots.status===200?robotsParser(robotsUrl,robots.body):null;
          metrics.robots.observe(url,robots,u=>policy?.isAllowed(u,userAgent)===true);
        }
        if (robots.status !== 404 && (robots.status !== 200 || !robotsAllowsDiscovery(robots.body, url))) throw new Error('Robots policy deferred');
        if(task.linkPath && robots.status===200 && [task.merchant.website,task.linkPath.via,task.linkPath.through]
          .some(u=>u && !robotsAllowsDiscovery(robots.body,u))) throw new Error('Robots policy deferred');
        const owner=task.merchant||task.homepageMerchant;
        const mapSource=daily && !task.route && !task.centre && !task.pinnedFood && (task.sitemap || task.sitemapRoot || !task.merchant)
          ?mapDeclaration(robots,owner,now):undefined;
        if((task.sitemap || task.sitemapRoot) && (!mapSource || mapSource.url!==(task.sitemap?.root||task.sitemapRoot)
          || !robotsAllowsDiscovery(robots.body,mapSource.url)
          || (task.sitemapRoot && !robotsAllowsDiscovery(robots.body,task.linkPath.sitemap))
          || !robotsAllowsDiscovery(robots.body,owner.website))) throw new Error('Robots policy deferred');
        const delay = robots.status === 200 ? robotsParser(new URL('/robots.txt', url).href, robots.body).getCrawlDelay(userAgent) || 0 : 0;
        if (delay > 15) throw new Error('Long crawl delay deferred');
        await wait(Math.max(500, delay * 1000));
        failurePhase='page';
        // Positive candidates need full re-extraction of the current terms and dates.
        const cache=daily && !task.cityPage && !task.route && !task.sitemap && dailyCache({task,supplement,previous,now});
        const cachedEmpty = !daily && !previous?.dailyCache && previous?.status === 'ok' && previous.offerHash && previous.validatorUrl === url
          && !task.lookup && (!supplement || sameResearchProof(supplement,previous))
          && !(previous.deals || previous.homepageDeals || []).length && !previous.retailDeals?.length
          && (!task.centre || previous.centrePage === task.centre.kind);
        // Rehydrate legacy or evicted evidence on the next scheduled GET.
        // Never invite a 304 when the private reader has no matching body.
        const missingOriginal=cache && intake && previous?.dailyCache
          && !intake.hasOriginal(url,previous.dailyCache.html);
        const reuseAllowed=cache && !mapSource && !previous?.mapSource && !missingOriginal;
        const validators = reuseAllowed ? cache.validators : {};
        if (cachedEmpty && previous.etag) validators['if-none-match'] = previous.etag;
        else if (cachedEmpty && previous.lastModified) validators['if-modified-since'] = previous.lastModified;
        const pageAllowed = value => {
          if (pinned && value !== url) return false;
          if (daily && (new URL(value).origin!==new URL(url).origin ||
            merchantCoverageWebsite(value)?.replace(/\/$/,'')!==url.replace(/\/$/,''))) return false;
          if ((daily || task.merchant || pinned) && robots.status === 200 && !robotsAllowsDiscovery(robots.body, value)) return false;
          if (!task.benefitKind && !task.chainPage) return true;
          // Public benefit pages can redirect to a sign-in or app deep link.
          // Accept only the known path (with optional trailing slash).
          return merchantCoverageWebsite(value)?.replace(/\/$/, '') === url.replace(/\/$/, '');
        };
        intake?.check();
        const page = await fetchPage(url, 0, daily || task.merchant || pinned ? new URL(url).origin : '', pageAllowed, validators,task.asPdf,Boolean(task.sitemap),intake?.check);
        if ((daily || pinned) && !pageAllowed(page.url)) throw redirectError(url, page.url);
        if(page.headers?.['retry-after']) throw httpError(page);
        if(daily) {
          if(intake && (page.status===200 || page.status===304)) {
            observation=intake.capture(task,page,clock());
            if(page.status===304 && missingOriginal)observation.missingOriginal=previous.dailyCache;
          }
          if(task.sitemap) {
            if(page.status!==200) throw httpError(page);
            failurePhase='parse';
            targetState[url]=readMapPage(task,page,now);
            continue;
          }
          const hit=reuseAllowed && cache.reuse(page);
          if(hit) {
            targetState[url]=hit;
            if(page.status===304) metrics.conditional++; else metrics.identical++;
            continue;
          }
        }
        if (!daily && page.status === 304 && page.url === url && Object.keys(validators).length) {
          targetState[url] = { ...previous, ...previousCoverage,
            lastSuccessfulAt: previousCoverage.lastSuccessfulAt ? now.toISOString() : null, checkedAt: now.toISOString(),
            ...merchantPageObservation(previous, previous) };
          delete targetState[url].socialLinks;
          saveLegacy(task);
          continue;
        }
        if (page.status !== 200) throw httpError(page);
        if(intake&&!daily) {
          observation=intake.capture('merchant:'+url,page.body,{url,finalUrl:page.url,
            kind:task.lookup?'lookup':task.merchant?'offer':'homepage'});
        }
        if(task.lookup){
          task.result=inspected(task,page,now);
          intake?.parsed(observation,[],task.result?.status==='deferred'
            ?{retry:'verification-required'}:{empty:'merchant-identity-reviewed'});
          continue;
        }
        if (page.status !== 200 || !/text\/html/i.test(page.headers['content-type'] || '')) throw new Error(`HTML unavailable (${page.status})`);
        failurePhase='parse';
        const coveragePage = safeCoveragePage(url, page.url);
        if(task.cityPage) {
          const source=cityPages.find(s=>s.url===url);
          if(!daily || !source || coveragePage!==url || !matchesMerchantPage(page.body,source)
            || /(?:^|[:,\s])(?:none|nofollow)(?=$|[,\s])/i.test(page.headers['x-robots-tag']||'')
            || /<meta\b[^>]*\b(?:nofollow|none)\b/i.test(page.body)) throw Error('Merchant identity unconfirmed');
          const cityCards=officialCards(page.body,source,url,now);
          const checkedAt=now.toISOString();
          targetState[url]={checkedAt,lastSuccessfulAt:checkedAt,status:'ok',policyVersion:2,httpStatus:200,
            cityPage:url,cityCards,homepageDeals:[],handles:[],offerUrls:[]};
          continue;
        }
        if (task.route && (coveragePage!==url || !matchesMerchantPage(page.body,task.homepageMerchant))) {
          throw new Error('Merchant identity unconfirmed');
        }
        if (supplement && (!coveragePage || !matchesMerchantPage(page.body,supplement))) {
          throw new Error('Merchant identity unconfirmed');
        }
        // Unlike a visible card, an XML path has no merchant label. Confirm
        // the public HTML identity before accepting any text on that page.
        if(task.linkPath?.sitemap && (coveragePage!==url || !matchesMerchantPage(page.body,task.merchant)))
          throw new Error('Merchant identity unconfirmed');
        // An extra menu has already passed the exact URL and merchant
        // identity checks above. Other alternate pages remain terminal.
        const menu=task.extraMenu && task.route?.kind==='menu';
        const enhanced=Boolean(daily && coveragePage===url && !task.pinnedFood && (!task.route || menu)
          && !task.centre && !task.linkPath?.through && !task.linkPath?.sitemap);
        const noFollow=/(?:^|[:,\s])(?:none|nofollow)(?=$|[,\s])/i.test(page.headers['x-robots-tag']||'');
        const diagnostics=daily ? {} : undefined;
        let hints;
        const retailReview = [];
        const retail = task.centre?.kind === 'retail'
          ? extractCentreRetailCards(page.body, { ...task.centre, url }, now, retailReview) : null;
        if (task.merchant) {
          // The final URL is the evidence URL; directory locations remain unverified leads.
          if(enhanced) hints=extractMerchantLinks(page.body,page.url,null,{enhanced,noFollow}).offerHints;
          offerState[url] = { ...(task.linkPath?{linkPath:task.linkPath}:{}), checkedAt: now.toISOString(), lastSuccessfulAt: coveragePage ? now.toISOString() : previousCoverage.lastSuccessfulAt, status: 'ok',
            deals: retail ? [] : extractMerchantOfferCandidates(page.body, { ...task, url: page.url }, now, diagnostics) };
          offerPageCandidatesThisRun.push(...(retail?.deals || offerState[url].deals));
        } else {
          // A fresh exact merchant response supplies the source only. Never
          // borrow an address or postcode from this list of centre tenants.
          const merchant = task.centre ? { name: task.centre.name, website: url,
            sourceUrl: url, observedAt: now.toISOString() } : task.homepageMerchant;
          const homepageDeals = !retail && merchant
            ? extractMerchantOfferCandidates(page.body, { url: page.url, merchant, pageKind: 'homepage', recoveredHomepage:Boolean(task.route) }, now, diagnostics)
            : [];
          // Replace the previous proof with this response. Empty pages must not
          // renew old offers; failed reads also replace the row below.
          const menuUrls=new Set();
          const { handles, offerUrls, socialLinks, offerHints } = extractMerchantLinks(page.body, page.url, daily ? link=>{
            if(menuUrls.size>=3) return;
            const menu=recoveryMenuUrl(link,page.url);
            if(menu && menu!==url) menuUrls.add(menu);
          } : undefined,{enhanced,noFollow});
          hints=offerHints;
          const currentCoverage = coveragePage ? {
            lastSuccessfulAt: now.toISOString(), coverageLinkEvidence: coverageLinks({ handles, offerUrls, socialLinks,menuUrls:[...menuUrls] },
              coveragePage, now.toISOString(), 'same-merchant-host-response'),
          } : previousCoverage;
          state[url] = { checkedAt: now.toISOString(), policyVersion: 2, status: 'ok',
            handles, offerUrls, ...currentCoverage, homepageDeals };
          const issue=districtContentProblem(page.body);
          if(issue) state[url].districtContentProblem=issue;
          homepageCandidatesThisRun.push(...(retail?.deals || homepageDeals));
        }
        if(daily) {
          if(enhanced && mapSource && robotsAllowsDiscovery(robots.body,mapSource.url) && !noFollow && !/<meta\b[^>]*\b(?:nofollow|none)\b/i.test(page.body))
            targetState[url].mapSource=mapSource;
          const receipt=linkReceipt(task,page,hints,now);
          if(receipt) targetState[url].linkReceipt=receipt;
          if(task.linkPath?.sitemap) targetState[url].mapIdentity=true;
          if(Object.keys(diagnostics).length) targetState[url].rejected=diagnostics;
        }
        if (task.centre) targetState[url].centrePage = task.centre.kind;
        if (supplement) Object.assign(targetState[url], {researchLabel:supplement.researchLabel,
          researchWebsite:supplement.website, researchReference:supplement.researchReference});
        if (retail) Object.assign(targetState[url], { retailDeals: retail.deals, retailHints: retail.hints, retailReview });
        Object.assign(targetState[url], merchantPageObservation(targetState[url], previous));
        if(intake&&!daily) {
          const row=targetState[url];
          intake.parsed(observation,[...(row.deals||[]),...(row.homepageDeals||[]),...(row.retailDeals||[])]);
        }
        if(daily) {
          stableDeals(targetState[url],previous,now);
          if(task.route) {
            targetState[url].recoveryProof={...task.route,at:now.toISOString(),httpStatus:200,identity:true};
          } else targetState[url]=cache.record(page,targetState[url]);
        } else if (page.url === url && (page.headers.etag || page.headers['last-modified'])) {
          targetState[url].validatorUrl = url;
          if (page.headers.etag) targetState[url].etag = page.headers.etag;
          if (page.headers['last-modified']) targetState[url].lastModified = page.headers['last-modified'];
        }
      } catch (error) {
        intake?.check();
        if(!daily&&observation&&!observation.children)intake.work.defer(observation,'verification-required');
        if(task.lookup){
          task.result=checkFailure(task,error,now);
          continue;
        }
        const failedAt=clock();
        const recovery=merchantFailureRecovery(error,previous,failedAt,!task.merchant,failurePhase);
        targetState[url] = { checkedAt: failedAt.toISOString(), policyVersion: 2, status: 'deferred',
          reason: recovery.failureKind, ...previousCoverage,...recovery,
          ...(daily && !task.merchant && !task.route && error.permanentWww===true
            && recovery.failureDetail==='redirect-www' ? {permanentWww:true} : {}),
          ...(error.hostWait || error.retryAt || (daily && [401,403,429].includes(recovery.httpStatus)) ? {dailyHostUntil:recovery.retryAt} : {}) };
        if(task.route && previous?.recoveryProof && recovery.failureKind==='transient-source-error')
          targetState[url].recoveryProof=previous.recoveryProof;
      } finally {
        if(daily) {
          intake?.check();
          completed.push(task);
          daily.record?.(task,targetState[url],metrics.robots.policies,completed.length,observation);
        }
      }
      if(!daily) saveLegacy(task);
    }
  }
  if (daily?.interrupted) {
    // An intake exception must stop admission, then join all four workers.
    // The cursor advances before any request. Only its untouched suffix can
    // be released without a response, even if an in-flight call failed.
    const joined = await Promise.allSettled(Array.from({length:4},async () => {
      try { await worker(); } catch (error) { stopped = true; throw error; }
    }));
    const failed = joined.find(result => result.status === 'rejected');
    if (failed) {
      try { await daily.interrupted(reservation,cursor); }
      catch { console.warn('Vienna interruption receipt unavailable; unresolved hosts remain held'); }
      throw failed.reason;
    }
  } else {
    await Promise.all(Array.from({ length: 4 }, worker));
  }
  if(daily) {
    const out=finishDaily(ledger,reservation,completed,state,offerState,metrics);
    // Failures use the actual response time. Keep the claim's Vienna date
    // even if the last response arrived just after midnight.
    const observed=districtWebsites(directory,state,now,options.now||new Date());
    out.report.districtWebsites=districtReport(observed,inputs.activeDeals,undefined,inputs.strongDeals);
    if(intake?.capacityHeld)out.report.storageDeferred=tasks.length-completed.length;
    measureYield({out,ledger,legacyHomes,legacyOffers,now,homepageMerchants,outcomes:inputs.outcomes});
    return out;
  }
  saveChecks(lookups,inputs,save,now);
  if(lookups.length){
    const changed=new Set(lookups.map(t=>t.lookup.v.id));
    const updated=researchLocations({merchants:rawDirectory.merchants.filter(v=>changed.has(v.id))},inputs,now);
    const rows=new Map(updated.directory.merchants.map(v=>[v.id,v]));
    directory={...directory,merchants:directory.merchants.map(v=>rows.get(v.id)||v)};
  }
  // Never replay cached candidates from withdrawn, reassigned or blocked sources.
  const active = records => Object.fromEntries(Object.entries(records).filter(([url,row]) => {
    if (!row.researchLabel) return true;
    const merchant = imported.get(row.researchWebsite);
    const site = state[row.researchWebsite];
    return merchant && sameResearchProof(merchant,row) && site?.status==='ok'
      && sameResearchProof(merchant,site)
      && !rules.paused(url) && research.allowed(url,merchant);
  }));
  const ordinary = currentMerchantCandidates(active(legacyOffers), now, active(legacyHomes));
  const candidates = ledger ? dailyIntake({pending:ordinary,daily:ledger,now,
    read:(file,otherwise)=>file===homepageFile?legacyHomes:file===offerFile?legacyOffers:read(file,otherwise)}) : ordinary;
  // Only cards read in this run enter the ordinary pending queue. A previous
  // success, an inaccessible page or a 304 cannot confirm a shop promotion.
  candidates.push(...[...homepageCandidatesThisRun, ...offerPageCandidatesThisRun]
    .filter(deal => deal.originSource === 'centre-retail-website'));
  intake.finish(candidates);
  save('docs/deals-pending-vienna-websites.json', { lastUpdated: now.toISOString(), runProvenance: githubRunProvenance(), source: 'vienna-merchant-website', deals: candidates });
  const accounts = discoveryAccounts(directory, state, now, research.allowed).filter(account => !research.blocked.has(account.username));
  save('docs/vienna-discovery-accounts.json', { generatedAt: now.toISOString(), attribution: directory.attribution, licenseUrl: directory.licenseUrl, accounts });
  const successfulPages = tasks.filter(task => task.lookup ? task.result && task.result.status!=='deferred'
    : (task.merchant ? offerState : state)[task.url]?.status === 'ok').length;
  const sourceFailures = tasks.flatMap(task => {
    if(task.lookup) return [];
    const row = (task.merchant ? offerState : state)[task.url];
    return row?.status === 'deferred' ? [{ url: task.url, pageKind: task.merchant ? 'offer' : 'homepage',
      reason: row.reason, failureKind: row.failureKind, httpStatus: row.httpStatus,
      failurePhase: row.failurePhase, failureDetail: row.failureDetail,
      retryAt: row.retryAt, consecutiveFailures: row.consecutiveFailures }] : [];
  });
  const sourceRetrySchedule = [[state, 'homepage'], [offerState, 'offer']].flatMap(([rows, pageKind]) =>
    Object.entries(rows).filter(([, row]) => row?.status === 'deferred').map(([url, row]) => ({
      url, pageKind, failureKind: row.failureKind || 'legacy-source-error',
      retryAt: new Date(merchantPageDueAt(row, pageKind === 'homepage', now)).toISOString(),
    }))).sort((a, b) => a.retryAt.localeCompare(b.retryAt) || a.url.localeCompare(b.url));
  // Distinguish elapsed page timers from future deadlines. The restricted
  // count is a subset of due timers, including fresh host refusals from
  // this run. Neither count implies directory membership or a fetch grant.
  const dueRetries = sourceRetrySchedule.filter(row => Date.parse(row.retryAt) <= +now);
  const currentRules = siteRestrictions(state, offerState, powerReport, now, inputs.checks);
  const restrictedRetries = dueRetries.filter(({ url }) =>
    !merchantCoverageWebsite(url, 'tracking') || !confirmed(url) || !currentRules.available(url));
  const report = { startedAt: now.toISOString(), finishedAt: new Date(+now + Date.now() - startTime).toISOString(),
    status: !tasks.length ? 'no-pages-due' : successfulPages === tasks.length ? 'completed' : 'completed-with-errors',
    successfulPages, failedPages: sourceFailures.length+lookups.filter(t=>t.result?.status==='deferred').length,
    sourceFailures, sourceRetrySchedule,
    sourceRetriesDue: dueRetries.length, sourceRetriesDueRestricted: restrictedRetries.length,
    nextSourceRetryAt: sourceRetrySchedule.find(row => Date.parse(row.retryAt) > +now)?.retryAt || null,
    generatedAt: now.toISOString(), runProvenance: githubRunProvenance(), venues: directory.merchants.length, websites: new Set(directory.merchants.map(m => m.website).filter(Boolean)).size,
    sitesAttemptedThisRun: sites.length+lookups.length, offerPagesAttemptedThisRun: offerTasks.length,
    venueChecks:{planned:lookups.length,verified:lookups.filter(t=>t.result?.status==='verified').length,
      deferred:lookups.filter(t=>t.result?.status==='deferred').length},
    chainPagesAttemptedThisRun: offerTasks.filter(task => task.chainPage).length,
    benefitPagesAttemptedThisRun: offerTasks.reduce((counts, task) => {
      if (task.benefitKind) counts[task.benefitKind] = (counts[task.benefitKind] || 0) + 1;
      return counts;
    }, {}),
    totalPageSlotsUsed: tasks.length, pageSlotBudget: budget,
    districtRotation: rotation.report(tasks),
    centreMerchants: centrePageReport(sources, tasks, state, offerState, now),
    offerCandidates: candidates.length, offerPagesDeferredThisRun: offerTasks.filter(t => offerState[t.url]?.status !== 'ok').length,
    homepageCandidatesThisRun: homepageCandidatesThisRun.length,
    homepageCandidateIdsThisRun: homepageCandidatesThisRun.map(deal => deal.id),
    offerPageCandidatesThisRun: offerPageCandidatesThisRun.length,
    offerPageCandidateIdsThisRun: offerPageCandidatesThisRun.map(deal => deal.id),
    retainedCandidateCount: candidates.filter(deal => ![...homepageCandidatesThisRun, ...offerPageCandidatesThisRun].some(row => row.id === deal.id)).length,
    websitesChecked: Object.keys(state).length,
    websitesReadable: Object.values(state).filter(s => s.status === 'ok').length,
    instagramAccounts: accounts.length, websiteLinkedAccounts: accounts.filter(a => a.evidenceKind === 'directory-and-website-link').length,
    districtCoverage: directory.merchants.reduce((s,m) => { const code = /^1(?:0[1-9]|1[0-9]|2[0-3])0$/.test(m.postcode) ? m.postcode : 'unknown'; s[code] = (s[code] || 0) + 1; return s; }, {}),
    note: 'Discovery leads, not verified offers. No live feed writes. TheFork excluded. Existing Graph quotas apply.' };
  save('reviews/vienna-merchant-discovery-report.json', report);
  (options.log || console.log)(JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runDiscovery().catch(error => { console.error(error.message); process.exitCode = 1; });
}
