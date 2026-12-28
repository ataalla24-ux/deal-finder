import { discoveryContentHash as discoveryVersion, discoveryReceiptKey as receiptId,
  loadDiscoveryState, saveDiscoveryState, archiveViennaPages, readViennaPageContent } from './discovery-work-state.js';
import {isArchived} from './discovery-archive.js';
import {publishDiscoveryCheckpoint} from '../scripts/discovery-work-publish.mjs';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from './discovery-work-handoff.js';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stamp = now => new Date(now).toISOString();
// Increment when the admission / evidence rules change. A new interpretation
// must never be suppressed by a decision for an older revision.
const FILTER_REVISION='discovery-20261218-1';
// Keep a reproducible sample of original terminal evidence for auditing.
// Neither pending observations nor handoffs enter the sample or byte cap.
const TERMINAL_SAMPLE_BYTES=16*1024*1024;

// Use only material inputs to identify a revision. In particular neither a
// collector's wall clock nor a refreshed signed media URL is new evidence.
export { discoveryVersion };

export function openCollectorState(source, options = {}) {
  if (!options.key && !process.env.DISCOVERY_STATE_KEY && !options.required && process.env.DISCOVERY_STATE_REQUIRED!=='1') {
    return collectorState(source, null, options);
  }
  const payload = loadDiscoveryState(source, options);
  const vienna=source==='vienna-websites',viennaSession={};
  let archive=false;
  const originalItem=row=>vienna&&row.item?.content?.page
    ? {...row.item,content:readViennaPageContent(row,options)} : row.item;
  const work=collectorState(source, payload, {
    ...options, originalItem, save: (next,commit={}) => {
      if(archive)archiveViennaPages(next.queue,options,viennaSession);
      saveDiscoveryState(source, next, archive?{...options,viennaSession}:options);
      if(process.env.DISCOVERY_STATE_DURABLE==='1') {
        // The input timestamp stays fixed for reproducibility. The durable
        // checkpoint interval must advance during a long-running collection.
        publishDiscoveryCheckpoint(source,{root:options.root,key:options.key,force:commit.force===true});
      }
    },
  });
  if(vienna) {
    work.archiveOriginals=()=>{
      archiveViennaPages(work.evidenceRows(),options,viennaSession);
      archive=true;
    };
    work.verifyOriginal=row=>Boolean(readViennaPageContent(row,options));
  }
  return work;
}

// Outstanding handoffs and unconfirmed submissions have to remain reachable
// even if a concurrent checkpoint added the hold after the inventory cut.
export function archivedCollectorRows(source,store,matchArchive=isArchived) {
  const waiting=new Set(store.receiptPending||[]);
  if(store.inFlight) waiting.add(receiptId(store.inFlight.key,store.inFlight.version));
  return new Set(store.queue.filter(row=>{
    if(!matchArchive(source,row)) return false;
    const token=receiptId(row.key,row.version);
    return !waiting.has(token) && store.receipts?.[token]?.stage!=='candidate-retained';
  }));
}

// The state module authenticates and persists these arrays privately. No
// provider response, retry link or unapproved deal belongs in a public log.
export function collectorState(source, payload, {now = new Date(), save = () => {}, originalItem=row=>row.item} = {}, matchArchive=isArchived) {
  const at = stamp(now);
  const store = payload ?? {version:1, source, queue:[], outbox:[], receipts:{}, decisions:{}};
  if (store.version !== 1 || store.source !== source || !Array.isArray(store.queue)
      || !Array.isArray(store.outbox) || !object(store.receipts || {}) || !object(store.decisions || {})) {
    throw Error('invalid-collector-checkpoint');
  }
  store.receipts ??= {};
  store.decisions ??= {};
  const id = row => receiptId(row.key, row.version);
  const index = (list, field) => {
    const records = new Map();
    for (const row of list) {
      if (typeof row?.key !== 'string' || !row.key || !/^[a-f0-9]{64}$/.test(row.version)
          || !Number.isFinite(Date.parse(row.firstSeenAt)) || !object(row[field]) || records.has(id(row))) {
        throw Error('invalid-collector-row');
      }
      records.set(id(row), row);
    }
    return records;
  };
  const queue = index(store.queue, 'item'), outbox = index(store.outbox, 'deal');
  const initial = new Set([...queue.keys(), ...outbox.keys()]);
  if (initial.size !== queue.size+outbox.size) throw Error('duplicate-collector-row');
  // Archive only exact observations present on open. The authenticated queue
  // (including body references), its balance, and the outbox remain intact.
  // Never treat an archived child as a receipt or a terminal decision.
  const archived=archivedCollectorRows(source,store,matchArchive);
  const active=row=>row && !archived.has(row) && queue.get(id(row))===row;
  const evidenceRows=()=>[...queue.values()];
  const sample=new Map();
  let retainedBytes=0;
  function sampleDecision(token,decision) {
    if(!decision.item)return;
    decision.originalHash??=discoveryVersion(decision.item);
    if(Date.parse(decision.at)<=+now-30*86400000) {delete decision.item;return;}
    const bytes=Buffer.byteLength(JSON.stringify(decision.item));
    if(bytes>TERMINAL_SAMPLE_BYTES) {delete decision.item;return;}
    sample.set(token,bytes);
    retainedBytes+=bytes;
  }
  function boundSample() {
    if(retainedBytes<=TERMINAL_SAMPLE_BYTES) return;
    // The receipt token is a cryptographic digest independent of the
    // verdict, arrival order and popularity of a merchant.
    for (const key of [...sample.keys()].sort().reverse()) {
      if(retainedBytes<=TERMINAL_SAMPLE_BYTES)break;
      retainedBytes-=sample.get(key);
      sample.delete(key);
      delete store.decisions[key].item;
    }
  }
  for(const [key,decision] of Object.entries(store.decisions))sampleDecision(key,decision);
  boundSample();
  const counters = {opening:initial.size, received:0, added:0, repeated:0, closed:0, merged:0};
  const isDone = token => discoveryDeliveryReceipt(token,store.receipts[token]) || Boolean(store.decisions[token]);
  const inputVersion=material=>discoveryVersion([FILTER_REVISION,material]);
  // Reading the original observation is not a new intake. A closed page
  // retains its timestamp even after the bounded raw sample is evicted.
  function firstSeen(key,material) {
    const token=receiptId(key,inputVersion(material));
    const row=queue.get(token)??outbox.get(token)??store.decisions[token]
      ??(discoveryDeliveryReceipt(token,store.receipts[token])?store.receipts[token]:null);
    if(row?.key===key&&typeof row.firstSeenAt==='string'&&Number.isFinite(Date.parse(row.firstSeenAt)))return row.firstSeenAt;
  }
  function receive(key, item, material = item) {
    if (typeof key !== 'string' || !key || !object(item)) throw Error('invalid-collector-input');
    const version = inputVersion(material), token = receiptId(key,version);
    counters.received++;
    const old = queue.get(token);
    if (old || outbox.has(token) || isDone(token)) {
      counters.repeated++;
      if (archived.has(old)) return;
      // Refresh temporary locators, without resetting age or retry information.
      if (old) old.item = structuredClone(item);
      return old;
    }
    const row={key,version,firstSeenAt:at,updatedAt:at,reason:'received',item:structuredClone(item)};
    queue.set(token,row);
    counters.added++;
    return row;
  }
  function defer(row, reason) {
    if (!active(row)) return;
    row.reason=reason;
    row.updatedAt=at;
  }
  function close(row, reason, merged = false) {
    if (!active(row) || !reason || row.children?.some(child=>archived.has(queue.get(id(child))))) return;
    // A terminal receipt retains the exact original hash and the same
    // byte/age-bounded sample policy as an inline capture.
    const item=originalItem(row);
    queue.delete(id(row));
    counters[merged ? 'merged' : 'closed']++;
    store.decisions[id(row)]={key:row.key,version:row.version,status:merged?'merged':'excluded',
      reason, at, firstSeenAt:row.firstSeenAt, merged,item,originalHash:discoveryVersion(item),
      ...(row.parent&&{parent:row.parent})};
    sampleDecision(id(row),store.decisions[id(row)]);
  }
  function split(row, children) {
    if (!active(row) || !Array.isArray(children) || !children.length
      || new Set(children.map(c=>c.key)).size!==children.length || children.some(c=>!c.key || c.key===row.key)) {
      throw Error('invalid-collector-split');
    }
    const refs=children.map(c=>({key:c.key,version:inputVersion(c.material===undefined?c.item:c.material)}));
    if (row.children && discoveryVersion(refs)!==discoveryVersion(row.children)) throw Error('conflicting-collector-split');
    row.children=refs;
    defer(row,'child-pending');
    return children.map(child=>{
      const current=receive(child.key,child.item,child.material);
      if(current) current.parent={key:row.key,version:row.version};
      return current;
    });
  }
  function stage(row, deal) {
    if (!active(row) || row.children || row.parked || !object(deal) || isDone(id(row))) {
      throw Error('invalid-collector-handoff');
    }
    const {key,version,firstSeenAt}=row;
    // Never inherit a receipt handle provided by an external source.
    const copy={...structuredClone(deal),_discoveryWork:{source,key,version}};
    outbox.set(id(row), {key,version,firstSeenAt,updatedAt:at,deal:copy,item:row.item,
      ...(row.parent && {parent:row.parent})});
    queue.delete(id(row));
  }
  // Superseded or currently unprovable offers must not be sent from a
  // previously accepted outbox. Keep their evidence for reconciliation.
  function park(row, reason) {
    if (!row || !outbox.delete(id(row))) return;
    const {key,version,firstSeenAt,deal}=row;
    queue.set(id(row), {key,version,firstSeenAt,updatedAt:at,reason,item:row.item || {deal},parked:true,
      parkedCandidateHash:discoveryCandidateHash(deal),...(row.parent&&{parent:row.parent})});
  }
  function checkpoint(extra={},commit={}) {
    for (const row of queue.values()) {
      if (!archived.has(row) && row.children?.length && row.children.every(child=>isDone(id(child)))) close(row,'all-children-resolved',true);
    }
    boundSample();
    const counts={...counters, pending:queue.size, awaitingDelivery:outbox.size};
    if (counts.opening+counts.added!==counts.closed+counts.merged+counts.pending+counts.awaitingDelivery) {
      throw Error('collector-balance-mismatch');
    }
    Object.assign(store,{updatedAt:at,queue:[...queue.values()],outbox:[...outbox.values()],counts:{...extra,...counts}});
    save(store,commit);
    return counts;
  }
  return {receive,firstSeen,defer,close,split,stage,park,checkpoint,store,
    evidenceRows, pending:()=>evidenceRows().filter(row=>!archived.has(row)), outgoing:()=>[...outbox.values()]};
}
