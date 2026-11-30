import fs from 'node:fs';
import path from 'node:path';
import {approvedDealPhotoURL,normalizeApprovedDealImage,photoDigest} from './deal-photo-contract.mjs';

const manifestPath = 'reviews/owner-photo-replacements.json';
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 2000;
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value;
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])) : value;
const digest = value => photoDigest(JSON.stringify(canonical(value)));

function boundedRead(root, relative, maximum) {
  const directory = fs.realpathSync(path.join(root,'reviews'));
  const file = path.join(root,relative);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > maximum
    || !fs.realpathSync(file).startsWith(directory+path.sep)) throw Error('owner-photo-review-file-invalid');
  return fs.readFileSync(file);
}

function state(deal, {requireLock=false}={}) {
  if (!text(deal?.id) || !approvedDealPhotoURL(deal.photoUrl,deal.id)) throw Error('owner-photo-state-invalid');
  const lock = normalizeApprovedDealImage(deal.approvedDealImage,deal.id,deal.photoUrl);
  if ((requireLock || Object.hasOwn(deal,'approvedDealImage')) && !lock) throw Error('owner-photo-lock-invalid');
  return {photoUrl:deal.photoUrl,sha256:deal.photoUrl.slice(-68,-4),lockSha256:digest(lock)};
}

function reviewDigest(root, snapshot) {
  return photoDigest(boundedRead(root,`reviews/deal-photos/${path.basename(new URL(snapshot.photoUrl).pathname)}.json`,100_000));
}

function decisionPayload(decision) {
  const {decisionSha256,...payload} = decision;
  return payload;
}

// This records a separate, explicit owner correction. It does not create a Slack
// reaction, grant permission for a photograph, or waive the normal photo checks.
export function createOwnerPhotoReplacementDecision({before,after,root=process.cwd(),reason,reviewedBy,reviewedAt=new Date().toISOString()}) {
  if (before?.id !== after?.id || !text(reason) || !text(reviewedBy) || !iso(reviewedAt))
    throw Error('owner-photo-decision-invalid');
  const from = state(before), to = state(after,{requireLock:true});
  if (from.sha256 === to.sha256) throw Error('owner-photo-replacement-must-change-image');
  const payload = {version:1,authorization:'owner-request',dealId:before.id,
    before:from,after:to,beforeReviewSha256:reviewDigest(root,from),afterReviewSha256:reviewDigest(root,to),
    reason,reviewedBy,reviewedAt};
  return {...payload,decisionSha256:digest(payload)};
}

function validDecision(row) {
  if (!row || row.version !== 1 || row.authorization !== 'owner-request' || !text(row.dealId)
    || !text(row.reason) || !text(row.reviewedBy) || !iso(row.reviewedAt)
    || !hex(row.beforeReviewSha256) || !hex(row.afterReviewSha256) || !hex(row.decisionSha256)
    || row.decisionSha256 !== digest(decisionPayload(row))) return false;
  for (const snapshot of [row.before,row.after]) {
    if (!snapshot || !approvedDealPhotoURL(snapshot.photoUrl,row.dealId) || !hex(snapshot.sha256)
      || !hex(snapshot.lockSha256) || !snapshot.photoUrl.endsWith(`-${snapshot.sha256}.jpg`)) return false;
  }
  return row.before.sha256 !== row.after.sha256;
}

export function ownerPhotoReplacementDecision(before,after,{root=process.cwd(),now=new Date()}={}) {
  try {
    const manifest = JSON.parse(boundedRead(root,manifestPath,1_000_000));
    if (manifest.version !== 1 || !Array.isArray(manifest.decisions) || manifest.decisions.length > 1000
      || manifest.decisions.some(row=>!validDecision(row))) return null;
    // Historical transitions can be appended, but a prior state cannot authorize
    // two competing replacements or silently gain a second approval record.
    const keys = manifest.decisions.map(row=>`${row.dealId}:${digest(row.before)}`);
    if (new Set(keys).size !== keys.length) return null;
    if (before?.id !== after?.id) return null;
    const from = state(before), to = state(after,{requireLock:true});
    const row = manifest.decisions.find(row=>row.dealId === before.id
      && digest(row.before) === digest(from) && digest(row.after) === digest(to));
    const previousApprovalTime = before.approvedDealImage ? Date.parse(before.approvedDealImage.approvedAt) : 0;
    if (!row || !Number.isFinite(+now) || Date.parse(row.reviewedAt) > +now + 5*60_000
      || Date.parse(row.reviewedAt) < previousApprovalTime
      || row.beforeReviewSha256 !== reviewDigest(root,from) || row.afterReviewSha256 !== reviewDigest(root,to)) return null;
    return row;
  } catch {return null;}
}
