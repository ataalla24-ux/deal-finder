import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ALL_DEAL_IMAGE_ASSETS} from '../scraper/deal-image-subject.js';
import {UNLABELLED_CATALOG_PATH} from '../scraper/owned-catalog-photos.js';
import {normalizeOriginalPhoto} from './original-deal-photo.mjs';
import {photoDigest} from './deal-photo-contract.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'docs/assets/deal-image-pilot');
const provenance = JSON.parse(fs.readFileSync(path.join(root, 'docs/assets/blog/photos/sources.json'), 'utf8'));
const catalog = {version: 2, assets: {}};
for (const asset of ALL_DEAL_IMAGE_ASSETS) {
  const proof = provenance.photos?.[asset.key];
  if (proof?.kind !== 'generated-editorial-symbol-photo' || proof.subject !== asset.subject
    || proof.overlays !== false || proof.inputWidth < 600 || proof.inputHeight < 400)
    throw Error('Owned image provenance changed');
  const source = fs.readFileSync(path.join(root, 'docs/assets/blog/photos', `${asset.key}.jpg`));
  // Decode/validate the existing normalized JPEG; never render text or replace
  // its source pixels. The catalogue copy must equal the original library file.
  const {bytes, size} = await normalizeOriginalPhoto(source, {reuseNormalizedBytes: true});
  if (!source.equals(bytes)) throw Error('Catalog must retain original source bytes');
  const sha256 = photoDigest(bytes), file = `${asset.key}-${sha256}.jpg`;
  fs.mkdirSync(directory, {recursive: true});
  const output = path.join(directory, file);
  if (fs.existsSync(output)) {
    if (!fs.readFileSync(output).equals(bytes)) throw Error('Immutable preview contents changed');
  } else fs.writeFileSync(output, bytes, {flag: 'wx'});
  catalog.assets[asset.key] = {key: asset.key, kind: 'editorial-illustration', file, sha256,
    sourceSha256: sha256, provenanceSha256: proof.sourceSha256, ...size, overlays: false};
}
fs.writeFileSync(path.join(root, UNLABELLED_CATALOG_PATH), JSON.stringify(catalog, null, 2) + '\n');
console.log(`Prepared ${Object.keys(catalog.assets).length} existing owned photos without overlays; no image API calls.`);
