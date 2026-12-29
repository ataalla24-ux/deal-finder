// Local, read-only view over the existing public pending file. No Slack API,
// state updates, publication grants, raw reason text or private queue imports.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { generatedPhotoInputHash, unlabelledPhotoKey, normalizeApprovedDealImage } from './deal-photo-contract.mjs';
import { readBoundPhotoSnapshot } from './original-deal-photo.mjs';
import { flightIdentity } from '../scraper/flight-finder.js';
import { FLIGHT_ALTERNATIVES_PATH, isViennaFlight } from '../scraper/vienna-flight-offer.js';
import { jobFingerprint } from '../scraper/automatic-photo-approval.js';
import { normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { DEAL_IMAGE_GENERATION_MODEL } from '../scraper/ai-credit-budget.js';
import { decodeCreditLedger } from '../scraper/instagram-shared-quota.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { privateCommunityRow } from './community-public-boundary.mjs';
import { MIN_EDITORIAL_DISCOUNT, editorialPeriod, editorialSignal, viennaDay } from '../scraper/editorial-priority.js';

const stages = {
  urgent:'Heute oder morgen fällige Schwerpunkte',
  focus:'Weitere Schwerpunkte',
  repair:'Gesperrte Schwerpunkte',
  dated:'Weitere Fristen in den nächsten sieben Tagen',
  rest:'Übrige offene Karten',
  blocked:'Übrige Sperren',
  closed:'Abgelaufen, bereits live oder abgelehnt'
};
const names = { pair:'1+1', free:'Gratis-Hinweis', conditional:'Gratis mit Bedingung', quantity:'Mehrkauf',
  discount:'Rabatt', limited:'Begrenzter Rabatt', conflict:'Widerspruch', other:'Sonstiges' };
const list = rows => Array.isArray(rows) ? rows : [];
const safe = value => String(value || '').replace(/https?:\/\/\S+|\S+@\S+|@\S+|(?:\+?\d[ ()/-]*){7,}/gu,'…')
  .replace(/[\p{C}|<>`*_\[\]\\]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,84);
const digest = value => createHash('sha256').update(value).digest('hex');
const actions = {
  'verify-binding':'Bild und Angebotsfassung stimmen nicht sicher überein. Bindung neu prüfen.',
  'subject':'Das Produkt ist für eine Abbildung nicht eindeutig belegt. Originalmotiv und Variante klären.',
  'visual':'Die visuelle Prüfung hat das Bild abgelehnt. Neues passendes Motiv separat prüfen.',
  'held':'Bild zurückgestellt. Grund an der Originalkarte prüfen.',
  'budget':'Bildprüfung pausiert. Reguläre Budgetprüfung abwarten.',
  'review-limit':'Beide Prüfversuche sind reserviert oder abgerechnet. Vorhandenes Prüfergebnis zum exakten Bild suchen. Keinen weiteren Versuch starten.',
  'attempt-limit':'Versuchsgrenze erreicht. Vorhandene Belege zum Bildauftrag prüfen. Keinen weiteren Versuch starten.',
  'retry':'Technische Bildprüfung ausstehend. Gespeicherte Aufnahme erneut prüfen lassen.',
  'prepared':'Bild vorbereitet. Zuordnung, aktuelle Freigabe und Live-Beleg prüfen.',
};
// Optional offline diagnosis. Never import budget contents into a report,
// reclassify a reservation as a successful review, or send a provider request.
// Input is the compact ledger from the ordinary accounting branch, via stdin.
function reviewLimits(serialized,now) {
  if(serialized===undefined)return new Set();
  try {
    if(JSON.parse(serialized)?.version!==2)throw Error();
    const ledger=decodeCreditLedger(serialized);
    if(ledger.version!==1 || !Array.isArray(ledger.reservations) || !Number.isFinite(ledger.pausedUntil))throw Error();
    const seen=new Set(), counts=new Map();
    for(const row of ledger.reservations) {
      const job=row.dealPhotoJob;
      if(job===undefined)continue;
      if(!job || Object.keys(job).length!==2 || !/^[a-f0-9]{64}$/.test(job.key)
        || typeof job.key!=='string' || !['review','brief','image'].includes(job.stage)
        || !['reserved','settled'].includes(row.status) || !Number.isFinite(row.usd) || row.usd<=0
        || !Number.isSafeInteger(row.at) || row.at<=0 || row.at>+now
        || typeof row.id!=='string' || !row.id || seen.has(row.id))throw Error();
      seen.add(row.id);
      if(job.stage==='review')counts.set(job.key,1+(counts.get(job.key)||0));
    }
    return new Set([...counts].filter(([,n])=>n>=2).map(([key])=>key));
  } catch { throw Error('Bildprüfungen im Budgetstand nicht eindeutig verifizierbar.'); }
}

function photoDiagnosis(d, cache, limits) {
  const block=d.approvalBlock;
  if (!block?.automaticPhoto || !d.id || d.pipelineLifecycle?.manualDecision!=='approved') return null;
  if (block.automaticPhoto!==jobFingerprint(d)) return 'verify-binding';
  const inputHash=generatedPhotoInputHash(d);
  const key=unlabelledPhotoKey(DEAL_IMAGE_GENERATION_MODEL,inputHash);
  const row=cache?.version===1 ? cache.entries?.[key] : null;
  if (!row) return null;
  if (row.generationKey!==key || row.inputHash!==inputHash || row.dealHash!==digest(d.id)
      || row.model!==DEAL_IMAGE_GENERATION_MODEL || row.generationVersion!==2) return 'verify-binding';
  if(row.status==='held') {
    if (row.reason==='subject-unproven') return 'subject';
    if (row.reason==='visual-review-failed') return 'visual';
    if (row.reason==='photo-stage-exhausted') return 'attempt-limit';
    return 'held';
  }
  if(row.status==='ready') return 'prepared';
  if(!['new','brief-ready','generated'].includes(row.status)) return null;
  if(row.status==='generated' && row.reason==='budget-paused' && limits.has(key))return 'review-limit';
  return row.reason==='budget-paused' ? 'budget' : 'retry';
}

// Predict the first normalization pass independently of any cached verdict.
// Even after a failed publication invalidates the job fingerprint, the
// current copy can still reproduce a mismatch. Never rebind or print it.
function photoNormalizationHint(d) {
  if (!/^[a-f0-9]{64}$/.test(d.approvalBlock?.automaticPhoto || '')) return null;
  try {
    if (generatedPhotoInputHash(d) !== generatedPhotoInputHash(normalizeDealRecord(d)))
      return 'Textaufbereitung ändert die Bildzuordnung. Angebotsfassung vor dem nächsten Versuch prüfen.';
    return null;
  } catch {
    return 'Bildzuordnung nach Textaufbereitung nicht prüfbar.';
  }
}

// A replayed Slack digest can lack the structured data and photo of a parked
// flight. The archive is evidence of a past decision only. Never transfer its
// approval, clear a blocker or interpret a departure date as a current quote.
function flightArchive(root) {
  try {
    const file=path.join(root,FLIGHT_ALTERNATIVES_PATH);
    const stat=fs.lstatSync(file);
    if (!stat.isFile() || stat.size>4_000_000) return [];
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    return data?.version===1 ? list(data.deals) : [];
  } catch { return []; }
}

function sameArchivedFlight(d, archive, root, now) {
  const block=d.approvalBlock;
  if (d.originSource!=='Flights Vienna' || d.source!=='Slack Digest' || d.flight || d.approvedAt || d.publishedAt
    || d.editedInSlack || d.slackEditedFields?.length || d.liveEditedFields?.length || d.pipelineLifecycle?.publishedAt
    || d.pipelineLifecycle?.stage!=='manually-approved' || d.imageApprovalRequired!==true
    || d.pendingDealImage || d.approvedDealImage || d.photoUrl || d.generatedDealImage || d.imageApprovalContextHash
    || block?.reasons?.length!==1 || block.reasons[0]!=='Bildfreigabe ausstehend: Das in Slack bestätigte Foto ist noch nicht vollständig vorbereitet oder passt nicht mehr zum Angebot.'
    || ![d.slackTs,d.slackThreadTs].every(v=>typeof v==='string' && /^\d{10}\.\d{6}$/.test(v))
    || d.slackTs===d.slackThreadTs) return false;
  const matches=archive.filter(a=>a?.id===d.id || a?.slackTs===d.slackTs);
  if (matches.length!==1) return false;
  const [a]=matches;
  if (!isViennaFlight(a) || privateCommunityRow(a) || a.submissionId || a.communityPhotoRefresh
    || a.pipelineLifecycle?.stage!=='published' || a.pipelineLifecycle.manualDecision!=='approved'
    || a.rejectedAt || a.hidden || a.approvalBlock || !['ok','warning'].includes(a.validity?.status)
    || !(Date.parse(a.approvedAt)<=Date.parse(block.checkedAt) && Date.parse(block.checkedAt)<=+now)
    || !['id','slackTs','slackThreadTs','brand','title','category','type','url','validUntil'].every(k=>a[k] && a[k]===d[k])
    // The Slack import and the live validator serialize the same end day differently.
    || ![d.validUntil,d.validUntil+'T23:59:59.999Z'].includes(d.expires)
    || d.validOn || d.validFrom || a.validOn || a.validFrom
    || typeof d.description!=='string' || a.description!==d.description.replaceAll('&gt;','>')) return false;
  try {
    const f=a.flight, city=f.destination.city, out=f.outbound.departureDate, back=f.inbound.departureDate;
    // The flight ID excludes price. Check both the recorded fare and itinerary.
    if (a.id!=='flight-'+digest(flightIdentity(f)).slice(0,20) || a.url!==f.bookingUrl
      || a.validUntil!==out || a.brand!==f.provider || !city || !f.destination.country
      || f.price.currencyCode!=='EUR' || !Number.isFinite(f.price.value) || f.price.value<=0
      || f.price.formatted!=='€'+f.price.value.toFixed(2) || a.title!=='Hin & zurück nach '+city+' ab '+f.price.formatted
      || a.description!=='Roundtrip Wien -> '+city+', '+f.destination.country+' · '+f.tripDurationDays+' Tage · '+out+' → '+back
      || !(f.tripDurationDays>0 && Date.parse(back)-Date.parse(out)===f.tripDurationDays*86400000)) return false;
    const lock=normalizeApprovedDealImage(a.approvedDealImage,a.id,a.photoUrl);
    if (lock?.assetKey!=='ibiza' || lock.catalogVersion!==2 || !(Date.parse(lock.approvedAt)<=Date.parse(block.checkedAt))) return false;
    const {review}=readBoundPhotoSnapshot(a,{root});
    return review.ownedCatalog?.assetKey===lock.assetKey && review.sha256===lock.sha256
      && review.titleAtReview===a.title && review.brandAtReview===a.brand && review.reviewedAt===lock.approvedAt;
  } catch { return false; }
}

// The short list is a reading order, never a delivery limit or a grant.
// Same-provider variants stay independent. The daily sample is deterministic
// for the same set of IDs, including across data refreshes and restarts.
function reviewBlock(rows, visible, day) {
  const pool=rows.filter(r=>r.id && !r.blocked && !r.approved && r.active && r.stage!=='closed'
    && r.period.status!=='conflict' && r.signal.kind!=='conflict'
    && !r.hints.some(h=>['Ausschluss prüfen','Dublettenverdacht','Graph-Widerspruch'].includes(h)));
  const provider=r=>String(visible[r.position-1].brand||r.id).normalize('NFKC').trim().toLowerCase();
  const focus=[],owners=new Set();
  for(const firstPass of [true,false]) {
    for(const r of pool) {
      if(focus.length>=5) break;
      if(!['urgent','focus'].includes(r.stage)||focus.includes(r)) continue;
      if(firstPass && owners.has(provider(r))) continue;
      owners.add(provider(r));
      focus.push(r);
    }
  }
  const sample=pool.filter(r=>!focus.includes(r) && r.stage!=='urgent')
    .map(r=>[digest(JSON.stringify(['editorial-v1',day,r.id])),r])
    .sort(([a],[b])=>a.localeCompare(b)).slice(0,2).map(([,r])=>r);
  const groups=new Map();
  for(const r of rows.filter(r=>r.id && r.stage!=='closed' && !r.hints.includes('ID mehrfach oder ungültig'))) {
    const d=visible[r.position-1];
    if(!d.brand || typeof d.url!=='string' || !d.url.startsWith('https://')) continue;
    const key=JSON.stringify([provider(r),d.url]);
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(r.id);
  }
  return {focus:focus.map(r=>r.id),sample:sample.map(r=>r.id),
    samePage:[...groups.values()].filter(ids=>ids.length>1)};
}

const reasonHints = [
  [/abgelaufen|offer-expired|\bexpired\b/i, 'Ablauf gemeldet'],
  [/älter als|post-too-old|veraltet/iu, 'Quelle zu alt'],
  [/bild|foto|photo/iu, 'Bildfreigabe offen'],
  [/westfield|scs-filiale/iu, 'Autorisierter Center-Beleg fehlt'],
  [/nicht eindeutig in wien|standort|filiale|adresse/iu, 'Ort nicht belegt'],
  [/gewinnspiel|verlosung|ausgeschlossene quelle|excluded-promotion|alkohol|selbst syndiziert/iu, 'Ausschluss prüfen'],
  [/allgemeine empfehlung|kein konkretes angebot|kein eigentlicher deal|lieferung\/versand/iu, 'Vorteil ungeklärt'],
  [/meta-graph/iu, 'Graph-Widerspruch'],
  [/offizielle aktion|beleg|quelle|http|url ungültig/iu, 'Aktueller Originalbeleg fehlt'],
  [/titel|beschreibung|inhalt/iu, 'Text unvollständig'],
  [/bereits live|duplikat/iu, 'Dublettenverdacht'],
  [/ablaufdatum|zeitraum|datum/iu, 'Termin ungeklärt']
];
function diagnosis(d, ambiguous) {
  const reasons = [...list(d.approvalBlock?.reasons), ...list(d.queueValidationReasons), ...list(d.validity?.reasons)];
  if (d.metaGraphBlockingReason) reasons.push('Meta-Graph '+d.metaGraphBlockingReason);
  const hints = reasonHints.filter(([re]) => reasons.some(r => re.test(r))).map(([,label]) => label);
  if (ambiguous) hints.push('ID mehrfach oder ungültig');
  const approval = Boolean(d.approvalBlock);
  const validation = Boolean(d.queueValidationBlocked || d.metaGraphBlockingReason || ['blocked','invalid','expired'].includes(d.validity?.status));
  if ((approval || validation) && !hints.length) hints.push('Sperrgrund in Originalkarte prüfen');
  return { approval, validation, hints, blocked:approval || validation || ambiguous };
}
function nextStep(row, d) {
  const { period, signal, hints } = row;
  if (row.active === false) return 'Kein erneuter Versand. Verlauf abgleichen.';
  if (period.expired || hints.includes('Ablauf gemeldet')) return 'Nur mit neuem Zeitraum und neuem Original erneut prüfen.';
  if (hints.includes('ID mehrfach oder ungültig')) return 'Identität vor Bearbeitung trennen.';
  if (signal.kind === 'conflict' || hints.includes('Ausschluss prüfen')) return 'Ausschluss oder Widerspruch am Original klären.';
  if (row.archivedFlight) return 'Mit der archivierten Flugvariante abgleichen. Preis und Verfügbarkeit vor einer Anzeige neu prüfen.';
  if (row.imageReview && hints.includes('Bildfreigabe offen')) return actions[row.imageReview];
  if (hints.includes('Bildfreigabe offen')) return 'Passendes Motiv separat prüfen. Bildfreigabe einholen.';
  if (hints.includes('Autorisierter Center-Beleg fehlt')) return 'Autorisierte Center-Quelle und teilnehmende Filiale prüfen.';
  if (signal.nordsee) return 'Coupon und Wiener Teilnahme prüfen. Filialausschlüsse übernehmen.';
  if (signal.museum) {
    if (/winterexpress/iu.test(d.description)) return 'Fahrpreis und Museumseintritt mit getrennten Altersgrenzen prüfen.';
    if (/tipps|ideen für euch/iu.test(d.description)) return 'Einzeltermine trennen und beim jeweiligen Haus belegen.';
    return 'Eintritt, Altersgrenzen und Termin direkt beim Haus prüfen.';
  }
  if (hints.includes('Ort nicht belegt')) return 'Einlösestelle anhand einer offiziellen Ortsangabe belegen.';
  if (hints.includes('Quelle zu alt')) return 'Aktuellen Originalbeleg für dieselbe Aktion einholen.';
  if (signal.kind === 'pair' && /lieferando|wolt|foodora/iu.test(d.description)) return 'Artikel und Filiale im aktuellen Liefermenü belegen. Banner allein reicht nicht.';
  if (signal.kind === 'pair') return 'Artikel, Kaufmenge, Berechtigung und Zeitraum bestätigen.';
  if (signal.kind === 'free') return 'Kostenfreiheit, Kaufpflicht und Kontingent prüfen.';
  if (signal.kind === 'conditional') return 'Berechtigung, Mindestkauf und Zusatzkosten belegen.';
  if (signal.kind === 'discount' && /cashback/iu.test(d.title)) return 'Erstattungsweg, Kontingent und App-Bedingungen prüfen.';
  if (signal.kind === 'limited') return 'Höchstwert und Rabatt für den gesamten Einkauf unterscheiden.';
  if (signal.kind === 'discount') return 'Vergleichspreis, Produkt und Kosten abgleichen.';
  return row.blocked ? 'Sperrgrund mit neuem Beleg klären.' : 'Original, Einlöseweg und Zeitraum prüfen.';
}

export function buildEditorialRevisit(live, pending, {now = new Date(), photoCache, photoLedger, root = process.cwd()} = {}) {
  const limits=reviewLimits(photoLedger,now);
  let archive;
  const liveIds = new Set(live.map(d => d.id).filter(Boolean));
  const visible = pending.filter(d => !privateCommunityRow(d) && !d.submissionId && !d.communityPhotoRefresh);
  const ids = new Map();
  for (const d of visible) ids.set(d.id,(ids.get(d.id)||0)+1);
  const rows = visible.map((d,index) => {
    const id = /^[\w.:-]{1,140}$/u.test(d.id || '') ? d.id : null;
    const period = editorialPeriod(d,now), signal = editorialSignal(d);
    const status = diagnosis(d,!id || ids.get(id)>1);
    const rejected = Boolean(d.rejectedAt) || d.manualDecision==='rejected' || d.pipelineLifecycle?.manualDecision === 'rejected' || d.pipelineLifecycle?.stage === 'manually-rejected';
    const isLive = liveIds.has(id);
    const active = !isLive && !rejected;
    const featured = signal.nordsee || signal.museum || signal.strength >= 3;
    const soon = period.daysLeft !== null && period.daysLeft <= 1;
    const closed = !active || period.expired || status.hints.includes('Ablauf gemeldet');
    const stage = closed ? 'closed'
      : status.blocked ? (featured || signal.kind === 'conditional' ? 'repair' : 'blocked')
      : featured ? (soon ? 'urgent' : 'focus')
      : period.daysLeft !== null && period.daysLeft <= 7 ? 'dated' : 'rest';
    const queued = Date.parse(d.pipelineLifecycle?.slackSentAt || d.slackSentAt);
    const row = { id, position:index+1, label:safe(d.title || d.brand), active, stage, period, signal, ...status,
      approved:d.pipelineLifecycle?.manualDecision === 'approved', isLive, rejected,
      queuedDay:Number.isFinite(queued) && queued<=+now ? viennaDay(new Date(queued)) : '',
      automaticPublicationAllowed:false };
    row.imageReview = id ? photoDiagnosis(d,photoCache,limits) : null;
    if (!closed && id && ids.get(id)===1 && row.approved && row.hints.includes('Bildfreigabe offen')) {
      const hint=photoNormalizationHint(d);
      if (hint) row.hints.push(hint);
      if (!row.imageReview && !row.validation && /^flight-[a-f0-9]{20}$/.test(id)
        && visible.filter(p=>p.slackTs===d.slackTs).length===1
        && sameArchivedFlight(d,archive ??= flightArchive(root),root,now)) {
        row.archivedFlight=true;
        row.hints.push('Dieselbe Flugvariante ist mit Bildbeleg archiviert.');
      }
    }
    row.action = nextStep(row,d);
    return row;
  });
  const order = Object.keys(stages);
  rows.sort((a,b) => order.indexOf(a.stage)-order.indexOf(b.stage)
    || (a.period.daysLeft ?? Infinity)-(b.period.daysLeft ?? Infinity)
    || b.signal.strength-a.signal.strength
    || Number(b.approved)-Number(a.approved)
    || (b.signal.discount || 0)-(a.signal.discount || 0)
    || (a.queuedDay || 'z').localeCompare(b.queuedDay || 'z') || a.position-b.position);
  return { checkedAt:now.toISOString(), day:viennaDay(now), total:rows.length,
    reviewBlock:reviewBlock(rows, visible, viennaDay(now)),
    byStage:Object.fromEntries(order.map(stage => [stage,rows.filter(r=>r.stage===stage).length])),
    blocked:rows.filter(r=>r.blocked).length, approvedBlocked:rows.filter(r=>r.approved && r.blocked).length,
    nordsee:rows.filter(r=>r.signal.nordsee).length, museums:rows.filter(r=>r.signal.museum).length,
    automaticPublicationAllowed:false, rows };
}

function when(period) {
  if (period.status === 'conflict') return 'Datum prüfen';
  if (period.status === 'estimated') return 'Nur Prüffrist';
  if (period.status === 'recurring') return 'Wiederkehrend';
  if (period.end) return (period.expired ? 'Abgelaufen ' : 'Bis ')+period.end;
  return period.start ? 'Ab '+period.start : 'Ende offen';
}
export function formatEditorialRevisit(report) {
  const out=['','## Redaktionelle Wiedervorlage','',
    'Wien, '+report.day+' · '+report.total+' Karten · '+report.blocked+' mit Sperre oder Klärungsbedarf zur ID · '+report.approvedBlocked+' davon mit gespeicherter Zustimmung.',
    '',report.nordsee+' NORDSEE-Karten und '+report.museums+' Museumsbezüge im gesamten Bestand. Die Sortierung bevorzugt 1+1, konkrete Gratis-Hinweise und Rabatte ab '+MIN_EDITORIAL_DISCOUNT+' %. Bedingungen und Kaufpflicht immer am Original prüfen.',
    '', 'Zur Bearbeitung die ID der bestehenden Karte in Slack suchen. Datumsangaben sind gespeicherte Hinweise. Interne Prüffristen sind kein Aktionsende. Kein Versand und keine automatische Freigabe.',''];
  if (report.reviewBlock) {
    const cards=new Map(report.rows.map(r=>[r.id,r]));
    const block=report.reviewBlock;
    for(const [ids,head] of [[block.focus,'Zuerst prüfen'],[block.sample,'Tägliche Stichprobe aus dem übrigen Bestand']]) {
      if (ids.length) out.push('### '+head,'', ...ids.map(id=>' - `'+id+'` '+cards.get(id).label+' · '+when(cards.get(id).period)), '');
    }
    const selected=new Set([...block.focus,...block.sample]);
    const pages=block.samePage.filter(ids=>ids.some(id=>selected.has(id)));
    if(pages.length) out.push('Weitere Karten derselben Originalseite einzeln prüfen.', '',
      ...pages.map(ids=>'- '+ids.map(id=>'`'+id+'`').join(' · ')), '');
  }
  for (const [stage,label] of Object.entries(stages)) {
    const n=report.byStage[stage];
    if (!n) continue;
    out.push('### '+label+' · '+n,'','| ID und Karte | Hinweis | Termin | Status | Nächster Schritt |','|---|---|---|---|---|');
    for (const r of report.rows.filter(row=>row.stage===stage)) {
      const s=r.signal;
      const benefit = [s.nordsee && 'NORDSEE', s.museum && 'Museum', names[s.kind],s.discount && s.discount+' %',
        s.restricted && s.kind !== 'conditional' && 'Bedingung'].filter(Boolean).join(' · ');
      const state=[r.isLive && 'Schon live',r.rejected && 'Abgelehnt',r.approved && 'Zustimmung',
        r.approval && 'Freigabe gesperrt',r.validation && 'Validierung gesperrt',...r.hints].filter(Boolean).join(' · ');
      out.push('| `'+(r.id||'Zeile '+r.position)+'` '+r.label+' | '+benefit+' | '+when(r.period)+' | '+(state||'Offen')+' | '+r.action+' |');
    }
    out.push('');
  }
  return out.join('\n')+'\n';
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const read = name => {
    const file = path.resolve('docs',name+'.json');
    const data = JSON.parse(fs.readFileSync(file,'utf8'));
    if (!Array.isArray(data.deals)) throw Error('Invalid deal list in '+file);
    return data.deals;
  };
  const at=process.argv.find(arg=>arg.startsWith('--at='));
  const now=at ? new Date(at.slice(5)) : new Date();
  const cache='reviews/generated-deal-images.json';
  const photoCache=fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache,'utf8')) : null;
  const photoLedger=process.argv.includes('--photo-ledger-stdin') ? fs.readFileSync(0,'utf8') : undefined;
  const report=buildEditorialRevisit(read('deals'),read('deals-pending-all'),{now,photoCache,photoLedger});
  process.stdout.write(process.argv.includes('--json') ? JSON.stringify(report,null,2)+'\n' : formatEditorialRevisit(report));
}
