import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ALL_DEAL_IMAGE_ASSETS} from './deal-image-subject.js';

export const UNLABELLED_CATALOG_PATH = 'docs/assets/deal-image-pilot/catalog-unlabelled.json';
const directory = 'docs/assets/deal-image-pilot';
const digest = value => createHash('sha256').update(value).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// Reuse existing owned JPEGs byte for byte. Historical labelled previews keep
// their separate catalog and URLs so a delivered Slack card remains immutable.
export function readUnlabelledCatalogPhoto(root, key) {
  const definition = ALL_DEAL_IMAGE_ASSETS.find(asset => asset.key === key);
  if (!definition) return null;
  const catalog = read(path.join(root, UNLABELLED_CATALOG_PATH));
  const row = catalog?.assets?.[key];
  if (catalog.version !== 2 || row?.key !== key || row.kind !== 'editorial-illustration'
    || row.overlays !== false || row.label !== undefined || row.labelBounds !== undefined
    || !/^[a-f0-9]{64}$/.test(row.sha256 || '') || row.sourceSha256 !== row.sha256
    || row.file !== `${key}-${row.sha256}.jpg`
    || !Number.isInteger(row.width) || !Number.isInteger(row.height)
    || row.width < 600 || row.height < 400 || row.width * row.height > 12_000_000) return null;
  const proof = read(path.join(root, 'docs/assets/blog/photos/sources.json')).photos?.[key];
  if (proof?.kind !== 'generated-editorial-symbol-photo' || proof.overlays !== false
    || proof.sourceSha256 !== row.provenanceSha256 || proof.subject !== definition.subject
    || proof.inputWidth < 600 || proof.inputHeight < 400) return null;
  const source = fs.readFileSync(path.join(root, 'docs/assets/blog/photos', `${key}.jpg`));
  const bytes = fs.readFileSync(path.join(root, directory, row.file));
  if (bytes.length > 1_500_000 || digest(source) !== row.sourceSha256 || digest(bytes) !== row.sha256) return null;
  return {...row, bytes, catalogVersion: 2, previewURL: `https://freefinder.at/assets/deal-image-pilot/${row.file}`};
}
