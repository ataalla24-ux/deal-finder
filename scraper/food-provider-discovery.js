import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { load } from 'cheerio';
import { FoodProviderClient, ProviderError } from './food-provider-client.js';
import { DAY, SCAN_PROVIDERS, trialWindowIssue, isDirectOnlyTarget, freeBudget, planRequests, scanTargets, validateLedger, sourceAvailable, powerPageAvailable, coveredPowerPages, canonicalPage, taskKey, nonHtmlProviderTarget } from './food-provider-policy.js';
import { POWER_FOOD_SOURCES } from './power-food-sources.js';
import { extractFoodOffers, discoverFoodLinks } from './power-food-extraction.js';
import { fetchOfficialFoodPage, verifyOfficialFoodDeal } from './power-food-verification.js';
import {openPageIntake} from './discovery-page-work.js';
import {discoveryCandidateHash} from './discovery-work-handoff.js';

const FILES = { state: 'docs/food-provider-state.json', report: 'docs/food-provider-report.json',
  pending: 'docs/deals-pending-food-providers.json', plan: 'output/food-provider-plan.json' };
async function read(file) { return JSON.parse(await fs.readFile(file, 'utf8')); }
async function write(file, data) {
  await fs.mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(data, null, 2) + '\n');
  await fs.rename(`${file}.tmp`, file);
}
const reason = error => error instanceof ProviderError ? error.message
  : error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'source-request-timeout'
    : error?.message === 'Not HTML' ? 'source-response-not-html'
      : Number(error?.httpStatus) ? `source-http-${Number(error.httpStatus)}` : 'source-or-processing-error';
export function applyYieldCooldown(state, results, now) {
  state.pages ||= {};
  for (const key of new Set(results.map(taskKey))) {
    const rows = results.filter(row => taskKey(row) === key);
    // Keep legacy root-only benchmark evidence compatible, but new page checks
    // must not pause every other promotion at the same merchant.
    const target = rows[0].url ? state.pages : state.sources;
    const entry = rows[0].url ? key : rows[0].source;
    if (rows.some(row => row.status === 'failed' || row.status === 'source-paused')) continue;
    if (target[entry]?.failureStage && Date.parse(target[entry].retryAt) > +now) continue;
    const examined = rows.filter(row => ['fetched', 'direct-sufficient', 'direct-no-offer', 'store-selection-required'].includes(row.status));
    if (!examined.length) continue;
    if (examined.some(row => row.verifiedIncrementalCandidates > 0)) {
      target[entry] = { attemptedAt: now.toISOString(), noGainCount: 0,
        retryAt: new Date(+now + DAY).toISOString() };
    } else {
      const noGainCount = Math.min(3, (target[entry]?.noGainCount || 0) + 1);
      target[entry] = { attemptedAt: now.toISOString(), noGainCount,
        retryAt: new Date(+now + Math.min(30, 7 * 2 ** (noGainCount - 1)) * DAY).toISOString(), reason: 'no-incremental-offers' };
    }
  }
}

export function rememberLinks(state, source, links, now) {
  state.discoveredPages ||= {};
  const pages = new Map((state.discoveredPages[source.name] || [])
    .filter(p => Date.parse(p.seenAt) >= +now - 14 * DAY && canonicalPage(p.url, source) === p.url).map(p => [p.url, p]));
  for (const value of links) {
    const url = canonicalPage(value, source);
    if (url) pages.set(url, { url, seenAt: now.toISOString() });
  }
  state.discoveredPages[source.name] = [...pages.values()];
}

export function mergeProviderPending(previous, fresh, known, now) {
  const combined = new Map();
  for (const d of [...previous, ...fresh]) {
    if (known.has(d.id) || Date.parse(d.providerDiscovery?.checkedAt || '') < +now - 2 * DAY
        || !Number.isFinite(Date.parse(d.providerDiscovery?.checkedAt || ''))) continue;
    combined.set(d.id, d);
  }
  return [...combined.values()];
}

export function summarizeProviderResults(results) {
  const summary = { pagesBySource: {}, statuses: {}, rejectionReasons: {}, verificationReasons: {},
    directCandidates: 0, renderedCandidates: 0, verifiedCandidates: 0 };
  for (const row of results) {
    summary.pagesBySource[row.source] = (summary.pagesBySource[row.source] || 0) + 1;
    summary.statuses[row.status] = (summary.statuses[row.status] || 0) + 1;
    summary.directCandidates += row.directCandidates || 0;
    summary.renderedCandidates += row.extractedCandidates || 0;
    summary.verifiedCandidates += row.verifiedCandidates || 0;
    for (const rejected of [...(row.directRejected || []), ...(row.rejected || [])])
      summary.rejectionReasons[rejected.reason] = (summary.rejectionReasons[rejected.reason] || 0) + 1;
    for (const candidate of row.candidates || []) if (!candidate.confirmed)
      summary.verificationReasons[candidate.reason] = (summary.verificationReasons[candidate.reason] || 0) + 1;
  }
  return summary;
}
async function usages(providers) {
  const result = {};
  for (const provider of providers) {
    try { result[provider] = await new FoodProviderClient(provider).usage(); }
    catch (error) {
      result[provider] = { provider, error: reason(error), httpStatus: Number(error.httpStatus) || 0,
        ...(error.retryAt ? { retryAt: error.retryAt } : {}) };
    }
  }
  return result;
}

export async function planFoodProviderRun(state, powerReport, mode, now, runId, readUsages = usages) {
  validateLedger(state);
  const deferredTargets = [];
  const targets = mode === 'scan' ? scanTargets(state, powerReport, now, { exclusions: deferredTargets }) : undefined;
  const preflight = planRequests(state, powerReport, {}, mode, now, runId, targets);
  const skipUsage = (mode === 'scan' && !targets.length)
    || preflight.skipped.some(row => row.reason === 'already-reserved-no-replay')
    || (mode === 'benchmark' && preflight.skipped.every(row => row.reason === 'no-eligible-distinct-source'));
  const availableProviders = SCAN_PROVIDERS.filter(provider => !trialWindowIssue(provider, now)
    && !(Date.parse(state.providerPauses[provider]) > +now));
  const usage = skipUsage || !availableProviders.length ? {} : await readUsages(availableProviders);
  for (const provider of availableProviders) {
    const account = usage[provider];
    if (![401, 402, 403, 429].includes(account?.httpStatus)) continue;
    state.providerPauses[provider] = failureDeadline(account.httpStatus, account.retryAt, now);
  }
  const plan = skipUsage ? preflight : planRequests(state, powerReport, usage, mode, now, runId, targets);
  return { runId, mode, createdAt: now.toISOString(), usage, ...plan, deferredTargets };
}

const hostOf = url => new URL(url).hostname.toLowerCase().replace(/^www\./, '');
const laterDeadline = (a, b) => Date.parse(a) > Date.parse(b) ? a : b;
const failureDeadline = (status, retryAt, at) => new Date(Math.max(Date.parse(retryAt) || 0,
  +at + ([401, 403, 404, 410].includes(status) ? 3 * DAY : DAY))).toISOString();

function recordTaskFailure(state, source, task, url, stage, error, at) {
  const httpStatus = Number(error.httpStatus) || 0;
  const failure = reason(error);
  const retryAt = failureDeadline(httpStatus, error.retryAt, at);
  const attemptedAt = at.toISOString();
  const explicitRefusal = [401, 403, 429].includes(httpStatus);
  const targetResponse = stage === 'direct-request' || (stage === 'provider-request' && /^target-http-/.test(failure));
  const accountResponse = ['account-usage', 'provider-request'].includes(stage) && !targetResponse;
  // ScrapingBee returns transparent target status codes. A render refusal with
  // no independent attribution must keep both requests on hold.
  const ambiguousRenderRefusal = stage === 'provider-request' && task.provider === 'scrapingbee'
    && /^provider-http-/.test(failure) && explicitRefusal;
  const hostRefusal = (targetResponse && explicitRefusal) || ambiguousRenderRefusal;
  const providerRefusal = accountResponse && failure !== 'provider-cost-limit'
    && (explicitRefusal || httpStatus === 402 || /cost/.test(failure));
  let scope = 'page';
  if (hostRefusal) {
    scope = 'host';
    const host = hostOf(url);
    for (const affected of POWER_FOOD_SOURCES.filter(entry => entry.name === source.name || hostOf(entry.url) === host)) {
      const prior = state.sources[affected.name];
      state.sources[affected.name] = { ...prior, attemptedAt, retryAt: laterDeadline(prior?.retryAt, retryAt), failureStage: stage, httpStatus };
    }
  }
  if (providerRefusal) {
    scope = hostRefusal ? 'provider-and-host' : 'provider';
    state.providerPauses[task.provider] = laterDeadline(state.providerPauses[task.provider], retryAt);
  }
  if (!task.url && !hostRefusal && stage !== 'account-usage' && (!providerRefusal || stage === 'provider-request')) {
    // Historical reservations without a page could only be paused by source.
    const prior = state.sources[source.name];
    state.sources[source.name] = { ...prior, attemptedAt, retryAt: laterDeadline(prior?.retryAt, retryAt), failureStage: stage, httpStatus };
    if (!providerRefusal) scope = 'source';
  } else if (task.url && !hostRefusal && !providerRefusal && stage !== 'account-usage') {
    state.pages ||= {};
    const key = taskKey(task);
    const prior = state.pages[key];
    state.pages[key] = { ...prior, attemptedAt, retryAt: laterDeadline(prior?.retryAt, retryAt), reason: failure, failureStage: stage, httpStatus };
  } else if (!hostRefusal && !providerRefusal) {
    scope = 'account-usage';
  }
  return { status: 'failed', stage, scope, reason: failure, httpStatus, retryAt };
}

export async function collectPlan(plan, state, powerReport, {
  now = new Date(), clientFor = provider => new FoodProviderClient(provider), fetchPage = fetchOfficialFoodPage,
  verify = verifyOfficialFoodDeal, save = async () => {}, clock = Date.now, maxRuntimeMs = 18 * 60_000,
  intake = openPageIntake('food-providers',{now}),
} = {}) {
  const results = [], candidates = [], direct = new Map(), verificationCache = new Map();
  const clients = new Map(), attemptedFinalUrls = new Set(), started = clock(), deadline = started + maxRuntimeMs;
  const currentTime = () => new Date(+now + Math.max(0, clock() - started));
  function parsePage(page,source,transport) {
    const raw=intake.capture(transport+':'+page.finalUrl,page.html,{url:page.finalUrl,source:source.name});
    const parsed=extractFoodOffers(page.html,source,{now,pageUrl:page.finalUrl});
    const retry=(!parsed.pageText?.trim()||/enable javascript|javascript.{0,20}(?:required|aktivieren)/i.test(parsed.pageText))
      ?'verification-required':'';
    const bindings=intake.parsed(raw,parsed.deals,{retry});
    intake.checkpoint();
    return {...parsed,bindings};
  }
  async function confirm({deals,bindings}, row, directIds, transport) {
    row.verifiedCandidates = 0;
    row.verifiedIncrementalCandidates = 0;
    row.unverifiedCandidates = 0;
    row.candidates = [];
    for (const deal of deals) {
      if (clock() >= deadline) { row.verificationStopped = true; break; }
      const confirmation = await verify(deal, { now: currentTime(), cache: verificationCache });
      row.candidates.push({ id: deal.id, title: deal.title, confirmed: confirmation?.ok === true,
        reason: confirmation?.ok ? '' : confirmation?.reason || 'verification-unavailable' });
      const observation=bindings.get(discoveryCandidateHash(deal));
      if (!confirmation?.ok) {
        row.unverifiedCandidates++;
        intake.work.defer(observation,'verification-required');
        continue;
      }
      row.verifiedCandidates++;
      if (!directIds.has(deal.id)) row.verifiedIncrementalCandidates++;
      const verified={ ...confirmation.deal, votes: 0, approved: false, reviewRequired: true,
        providerDiscovery: { provider: transport === 'direct' ? 'direct' : row.provider, checkedAt: currentTime().toISOString() } };
      if(observation) {
        observation.verifiedDeal=verified;
        intake.work.defer(observation,'awaiting-selection');
        intake.checkpoint();
      }
      candidates.push(verified);
    }
  }
  validateLedger(state);
  const reservation = state.reservations.find(r => r.runId === plan.runId);
  if (!reservation || reservation.startedAt || reservation.mode !== plan.mode
      || JSON.stringify(reservation.tasks) !== JSON.stringify(plan.tasks)) throw new Error('reservation-mismatch-or-started');
  if (+now - Date.parse(reservation.at) > 30 * 60_000 || Date.parse(reservation.at) > +now) throw new Error('stale-reservation');
  reservation.startedAt = now.toISOString();
  await save();
  for (const [index, task] of plan.tasks.entries()) {
    const source = POWER_FOOD_SOURCES.find(s => s.name === task.source);
    const url = task.url || source.url;
    const row = { provider: task.provider, source: source.name, url, reserved: task.cap };
    const unspent = () => { reservation.unspent ||= []; reservation.unspent.push(index); };
    let chargedAttempted = false;
    const nonHtml = nonHtmlProviderTarget(source, url);
    if (nonHtml) {
      // Old reservations remain auditable, but known binary targets never
      // cause a new direct/account/provider request from this HTML-only lane.
      results.push({ ...row, status: 'unsupported-media-deferred', ...nonHtml });
      unspent(); await save(); continue;
    }
    if (clock() >= deadline || !sourceAvailable(source, powerReport, state, currentTime())
        || !powerPageAvailable(source, powerReport, url, currentTime())) {
      results.push({ ...row, status: clock() >= deadline ? 'runtime-stopped' : 'source-paused' });
      unspent(); await save(); continue;
    }
    if (plan.mode === 'scan' && coveredPowerPages(source, powerReport.sources.find(s =>
      s.source === source.name && s.url === source.url)).has(canonicalPage(url, source))) {
      results.push({ ...row, status: 'covered-by-power' });
      unspent(); await save(); continue;
    }
    if (Date.parse(state.pages?.[taskKey(task)]?.retryAt || '') > +currentTime()) {
      results.push({ ...row, status: 'page-paused', retryAt: state.pages[taskKey(task)].retryAt });
      unspent(); await save(); continue;
    }
    let stage = 'direct-request';
    // Aliases can redirect to a page already processed or paused. Re-check
    // before each redirected request and before handing a final URL to a client.
    const checkRedirect = value => {
      const target = canonicalPage(value, source);
      if (!target || isDirectOnlyTarget(source, target) || nonHtmlProviderTarget(source, target))
        throw Object.assign(new Error('redirect-ineligible'), { redirectStatus: 'redirect-ineligible' });
      const held = state.pages?.[taskKey({ source: source.name, url: target })]?.retryAt;
      if (Date.parse(held) > +currentTime() || !powerPageAvailable(source, powerReport, target, currentTime()))
        throw Object.assign(new Error('page-paused'), { redirectStatus: 'page-paused' });
      const report = powerReport.sources.find(s => s.source === source.name && s.url === source.url);
      if (plan.mode === 'scan' && coveredPowerPages(source, report).has(target))
        throw Object.assign(new Error('covered-by-power'), { redirectStatus: 'covered-by-power' });
    };
    try {
      if (!direct.has(url)) direct.set(url, await fetchPage(url, source, { checkRedirect }));
      const baseline = direct.get(url);
      if (baseline.finalUrl !== url) checkRedirect(baseline.finalUrl);
      stage = 'direct-processing';
      const parsedDirect = parsePage(baseline,source,'direct');
      row.directCandidates = parsedDirect.deals.length;
      row.directRejected = parsedDirect.rejected;
      row.directVisibleTextCharacters = parsedDirect.pageText?.length || 0;
      rememberLinks(state, source, discoverFoodLinks(baseline.html, source, baseline.finalUrl, Infinity), now);
      state.sources[source.name] = { ...state.sources[source.name], attemptedAt: now.toISOString() };
      if (plan.mode === 'scan' && parsedDirect.deals.length) {
        row.status = 'direct-sufficient'; row.directCandidates = parsedDirect.deals.length;
        unspent();
        stage = 'verification';
        await confirm(parsedDirect, row, new Set(parsedDirect.deals.map(d => d.id)), 'direct');
        results.push(row);
        continue;
      }
      // Rendering another copy of the store picker cannot produce a local menu.
      const needsIkeaStore = source.name === 'IKEA Food'
        && new URL(baseline.finalUrl).pathname.startsWith('/at/de/food/salesareas/')
        && /Einrichtungshaus auswählen.{0,15}um das richtige Menü und die Preise zu sehen/i.test(parsedDirect.pageText);
      if (plan.mode === 'scan' && needsIkeaStore) {
        row.status = 'store-selection-required';
        row.reason = 'menu-and-prices-depend-on-store';
        unspent(); results.push(row); continue;
      }
      if (plan.mode === 'scan' && !source.render && row.directVisibleTextCharacters >= 400
          && !/enable javascript|javascript.{0,20}(?:required|aktivieren)/i.test(parsedDirect.pageText)) {
        row.status = 'direct-no-offer';
        row.reason = parsedDirect.rejected.length ? 'extracted-offers-rejected' : 'readable-page-without-extractable-offer';
        row.note = 'No browser credit spent; image/PDF-only offers are not established by this HTML check.';
        unspent(); results.push(row); continue;
      }
      const finalKey = `${source.name}|${canonicalPage(baseline.finalUrl, source)}`;
      if (plan.mode === 'scan' && attemptedFinalUrls.has(finalKey)) {
        results.push({ ...row, status: 'duplicate-final-url' }); unspent(); continue;
      }
      if (Date.parse(state.providerPauses[task.provider]) > +currentTime()) {
        results.push({ ...row, status: 'budget-stopped', reason: 'provider-paused' }); unspent(); continue;
      }
      const trialIssue = trialWindowIssue(task.provider, currentTime());
      if (trialIssue) {
        results.push({ ...row, status: 'budget-stopped', reason: trialIssue }); unspent(); continue;
      }
      stage = 'account-usage';
      if (!clients.has(task.provider)) clients.set(task.provider, clientFor(task.provider));
      const client = clients.get(task.provider);
      const usage = await client.usage();
      // This request's allocation is already reserved. Keep all other allocations
      // charged, including timeouts and cancelled runs; never refund optimistically.
      const remainingState = { ...state, reservations: state.reservations.map(r => r !== reservation ? r :
        { ...r, unspent: [...(r.unspent || []), index] }) };
      const blocked = freeBudget(task.provider, usage, remainingState, task.cap, currentTime(), plan.mode);
      if (blocked || clock() >= deadline) {
        results.push({ ...row, status: 'budget-stopped', reason: blocked || 'runtime-window' }); unspent(); continue;
      }
      attemptedFinalUrls.add(finalKey);
      chargedAttempted = true;
      stage = 'provider-request';
      const page = await client.scrape(source, baseline.finalUrl);
      stage = 'provider-processing';
      const parsed = parsePage(page,source,task.provider);
      const $ = load(page.html);
      $('script,style,noscript').remove();
      row.status = 'fetched';
      row.bytes = Buffer.byteLength(page.html);
      row.visibleTextCharacters = $('body').text().replace(/\s+/g, ' ').trim().length;
      row.reportedCredits = page.cost;
      row.directCandidates = parsedDirect.deals.length;
      row.extractedCandidates = parsed.deals.length;
      row.incrementalCandidates = parsed.deals.filter(d => !parsedDirect.deals.some(existing => existing.id === d.id)).length;
      row.offerLinks = discoverFoodLinks(page.html, source, page.finalUrl, Infinity);
      rememberLinks(state, source, row.offerLinks, now);
      row.rejected = parsed.rejected;
      stage = 'verification';
      await confirm(parsed, row, new Set(parsedDirect.deals.map(d => d.id)), 'provider');
      results.push(row);
    } catch (error) {
      intake.check();
      if (!chargedAttempted && !reservation.unspent?.includes(index)) unspent();
      if (stage === 'direct-request' && error.redirectStatus) {
        results.push({ ...row, status: error.redirectStatus });
      } else {
        results.push({ ...row, ...recordTaskFailure(state, source, task, url, stage, error, currentTime()) });
      }
    } finally {
      // Only proven pre-request skips are released. Failed, timed-out or
      // interrupted requests keep their full reservation, even if likely free.
      await save();
    }
  }
  applyYieldCooldown(state, results, now);
  intake.checkpoint();
  if (plan.mode === 'benchmark') state.benchmarkYieldApplied = true;
  await save();
  return { results, candidates: [...new Map(candidates.map(d => [d.id, d])).values()] };
}

export async function main(command = '--reserve') {
  if (!/^\d+$/.test(process.env.GITHUB_RUN_ID || '') || process.env.GITHUB_RUN_ATTEMPT !== '1')
    throw new Error('fresh-github-run-required-no-retries');
  const state = await read(FILES.state);
  validateLedger(state);
  const powerReport = await read('docs/power-scraper-report.json');
  const now = new Date();
  const runId = process.env.GITHUB_RUN_ID;
  const mode = process.env.FOOD_PROVIDER_MODE || 'scan';
  const intake=openPageIntake('food-providers',{now});
  if (mode === 'benchmark' && process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') throw new Error('manual-benchmark-only');
  if (command === '--reserve') {
    // Adopt the first benchmark's yield before scheduling another scan.
    try {
      const previous = await read(FILES.report);
      if (previous.mode === 'benchmark' && previous.finishedAt && !state.benchmarkYieldApplied) {
        applyYieldCooldown(state, previous.results || [], new Date(previous.finishedAt));
        state.benchmarkYieldApplied = true;
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const plan = await planFoodProviderRun(state, powerReport, mode, now, runId);
    if(!plan.tasks.length)intake.checkpoint();
    if (plan.tasks.length) state.reservations.push({ runId, mode, at: now.toISOString(), tasks: plan.tasks });
    await write(FILES.state, state);
    await write(FILES.plan, plan);
    await write(FILES.report, { ...plan, status: plan.tasks.length ? 'reserved' : 'skipped' });
    if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `allowed=${plan.tasks.length > 0}\n`);
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  if (command !== '--run') throw new Error('invalid-command');
  const plan = await read(FILES.plan);
  if (plan.runId !== runId || plan.mode !== mode) throw new Error('plan-run-mismatch');
  const output = await collectPlan(plan, state, powerReport, { now,intake, save: () => write(FILES.state, state) });
  const known = new Set();
  for (const file of await fs.readdir('docs')) {
    if (file === 'deals.json' || file.startsWith('deals-pending-') && file.endsWith('.json') && `docs/${file}` !== FILES.pending) {
      const value = await read(`docs/${file}`);
      for (const d of Array.isArray(value) ? value : value.deals || []) if (d.id) known.add(d.id);
    }
  }
  let previous = [];
  try { previous = (await read(FILES.pending)).deals || []; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // Pending evidence alone never bypasses the normal source and age gates.
  const deals = mergeProviderPending(previous, output.candidates, known, now);
  intake.finish(deals);
  await write(FILES.pending, { updatedAt: now.toISOString(), deals, totalDeals: deals.length });
  const report = { ...plan, finishedAt: new Date().toISOString(), status: output.results.some(r => r.status === 'failed' || r.status === 'unsupported-media-deferred')
      || plan.deferredTargets?.length ? 'partial' : 'completed',
    results: output.results, funnel: summarizeProviderResults(output.results), uniqueVerifiedCandidates: output.candidates.length,
    alreadyKnown: output.candidates.filter(d => known.has(d.id)).length,
    newPendingCandidates: output.candidates.filter(d => !known.has(d.id) && !previous.some(old => old.id === d.id)).length,
    pendingCandidates: deals.length,
    slackMessagesSent: 0, note: 'New pending candidates still require central Slack validation and human approval.' };
  await write(FILES.report, report);
  console.log(JSON.stringify(report, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv[2]).catch(() => { console.error('food-provider-run-failed; see sanitized report and reserved ledger'); process.exitCode = 1; });
