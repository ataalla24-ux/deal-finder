import fs from 'node:fs';
import { pendingSourceRowHash } from './repair-pending-source-content.mjs';
import { refreshPendingFoodPhotos } from './refresh-pending-food-photos.mjs';

if (process.env.FREEFINDER_GENERATED_DEAL_PHOTOS !== '0' || process.env.OPENAI_API_KEY)
  throw Error('Source review refresh requires an empty model key and disabled image generation');
const payload = JSON.parse(process.env.PENDING_DEAL_EDIT_PAYLOAD || '{}');
const prepared = JSON.parse(fs.readFileSync('.source-content-repair/prepared.json', 'utf8'));
const file = 'docs/deals-pending-all.json';
const document = JSON.parse(fs.readFileSync(file, 'utf8'));
const row = document.deals.find(deal => deal.id === payload.dealId);
if (!row || prepared.dealId !== payload.dealId || prepared.mode !== payload.mode
  || prepared.beforeHash !== payload.expectedHash || pendingSourceRowHash(row) !== prepared.afterHash
  || row.slackTs !== payload.expectedSlackTs) throw Error('Prepared source repair changed before Slack refresh');
const merchant = payload.mode === 'merchant' && row.id === 'meta-ig-18116992763200443'
  && row.brand === 'Hitomi Naschmarkt' && row.url === 'https://www.instagram.com/reel/Dgc9X7EIA5Q/'
  && JSON.stringify(prepared.changedFields) === '["brand"]';
if (!merchant && !(payload.mode === 'mcflurry' && row.id === 'g2-qbviee')) throw Error('Unreviewed source refresh');
const report = await refreshPendingFoodPhotos({ document,
  liveDeals: JSON.parse(fs.readFileSync('docs/deals.json', 'utf8')).deals,
  targets: [{ dealId: row.id, expectedSlackTs: payload.expectedSlackTs, expectedThreadTs: row.slackThreadTs }],
  apply: true, allowChangedSubjectSamePhoto: merchant,
  persist: async document => fs.writeFileSync(file, JSON.stringify(document, null, 2) + '\n') });
console.log(JSON.stringify(report));
