// One immutable inventory, not an age rule. No source, plaintext ID or URL
// leaves the authenticated read. A changed revision is a different intake.
import {createHash,createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';

export const archiveCut='2026-12-28T18:20:00.000Z';
export const archiveCommit='78c330ad21c4ed42e388cad05a7125f983b42d12';
const signature='d736fcc5d00d6c0e58402ab548f26d76f4c8445f0987a561651cb6ac7d015da6';
const hex=/^[a-f0-9]{64}$/;
export function archiveToken(source,key,version,secret) {
  if(typeof source!=='string'||!source||typeof key!=='string'||!key||!hex.test(version)
      || typeof secret!=='string'||!hex.test(secret)) throw Error('invalid-archive-reference');
  return createHmac('sha256',Buffer.from(secret,'hex'))
    .update(JSON.stringify(['discovery-once-v1',archiveCommit,source,key,version])).digest('hex');
}
export function archiveGuard(bytes,expected) {
  if(!hex.test(expected)||createHash('sha256').update(bytes).digest('hex')!==expected)
    throw Error('invalid-archive-file');
  const data=JSON.parse(bytes);
  if(data?.version!==1||data.snapshot!==archiveCommit||data.cut!==archiveCut||!Array.isArray(data.tags)
    ||!data.tags.length||data.tags.some((v,i)=>!hex.test(v)||(i>0&&v<=data.tags[i-1])))
    throw Error('invalid-archive-index');
  const tags=new Set(data.tags);
  return (source,key,version,secret)=>tags.has(archiveToken(source,key,version,secret));
}

let lookup;
export function archivedVersion(source,key,version) {
  const secret=process.env.DISCOVERY_STATE_KEY;
  if(!secret || !key || typeof key!=='string' || !hex.test(version)) return false;
  lookup??=archiveGuard(readFileSync(new URL('./discovery-archive-20261228.json',import.meta.url)),signature);
  return lookup(source,key,version,secret);
}

export function needsSettlement(row) {
  const m=row?.item;
  return Boolean(row?.deal || row?.retainedCandidate || row?.revisedCandidate
    || m?.submissionId || m?.businessSubmissionId || m?.submittedContent
    || ['community-submission','business-submission'].includes(m?.originSource)
    || /^(?:(?:community|business)[:_-]|merchant[-_]submission[:_-])/i.test(String(m?.id||''))
    || ['submitted','uncertain'].includes(row?.model?.status)
    || ['model-receipt-pending','candidate-handoff-pending','model-submitted'].includes(row?.reason));
}
export function isArchived(source,row) {
  return !!row && !needsSettlement(row) && archivedVersion(source,row.key,row.version);
}
