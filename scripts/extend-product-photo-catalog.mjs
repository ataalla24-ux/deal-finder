import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {normalizeOriginalPhoto} from './original-deal-photo.mjs';
import {photoDigest} from './deal-photo-contract.mjs';

const script = fileURLToPath(import.meta.url);
const help = `node scripts/extend-product-photo-catalog.mjs /private/review.json [--apply]
Validate a batch of reviewed, owned editorial JPEGs offline. Default is dry run.
Keep the manifest and evidence private. Place each normalized <key>.jpg beside
the manifest. Review the product, ownership and 2.7:1 crop before recording the
SHA-256 of those exact bytes. Use --apply only on the reviewed batch, then run
node --test scripts/test-extend-product-photo-catalog.mjs scripts/test-unlabelled-deal-image-catalog.mjs
Commit the three index changes and both JPEGs per product together. This does
not publish, generate images, request a provider, or approve any Slack card.

{"version":1,"assets":[{
  "key":"plum-streusel","product":"Zwetschken Streuselkuchen","category":"essen",
  "subject":"Zwetschken Streuselkuchen auf einem Teller",
  "sha256":"<64 lowercase hex characters>","rights":"owned-original",
  "rightsEvidence":"<private ownership record>","reviewedBy":"<reviewer>",
  "reviewedAt":"2026-12-01T10:00:00.000Z","approved":true,"cropChecked":true,
  "matchesProduct":true,"overlays":false,"revoked":false,
  "kind":"generated-editorial-symbol-photo","showsActualProduct":false
}]}`;

const library = 'docs/assets/blog/photos';
const pilot = 'docs/assets/deal-image-pilot';
const registry = 'scraper/reviewed-product-assets.js';
const manifestLine = /^const rows = \/\* reviewed-products-v1 \*\/(\[.*\]);$/gm;
const utf8 = buffer => buffer.toString('utf8');
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const check = (condition, message) => {if (!condition) throw Error(message);};
function read(file, limit) {
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Expected bounded, regular, non-symlink file');
  return fs.readFileSync(file);
}

function validateReview(row) {
  const {key, product, subject, category} = row;
  check(typeof key === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(key) && key.length <= 80,
    'Invalid product asset key');
  const label = text => typeof text === 'string' && text === text.normalize('NFC')
    && /^[\p{L}]+(?:[ -][\p{L}]+)+$/u.test(text) && text.length >= 6 && text.length <= 100;
  check(label(product) && label(subject) && (' ' + subject.toLocaleLowerCase('de-AT') + ' ')
    .includes(' ' + product.toLocaleLowerCase('de-AT') + ' ') && ['essen','kaffee','shopping'].includes(category)
    && !/(?:rabatt|aktion|gratis|kostenlos|sortiment|ausgewählt|gutschein|lieferung|bestellung|angebot|produkte|artikel|gerichte|auswahl|geschenk|alkohol|bier|wein|cocktail|schnaps|happy hour|\b(?:und|oder|statt|nicht|kein|ohne|avec|alkohol|rum|gin|diverse|verschiedene|waren)\b)/iu.test(product),
    'Expected one specifically named product');
  const evidence = value => typeof value === 'string' && value.trim().length > 1
    && value.length < 1024 && !/[<>\p{Cc}]/u.test(value);
  check(row.kind === 'generated-editorial-symbol-photo' && row.showsActualProduct === false
    && row.rights === 'owned-original' && row.approved === true && row.revoked === false
    && row.cropChecked === true && row.matchesProduct === true && row.overlays === false
    && evidence(row.rightsEvidence) && evidence(row.reviewedBy)
    && typeof row.reviewedAt === 'string' && Number.isFinite(Date.parse(row.reviewedAt))
    && new Date(row.reviewedAt).toISOString() === row.reviewedAt && Date.parse(row.reviewedAt) <= Date.now(),
    'Missing human product, rights, crop or provenance review');
}

// Validate the entire batch before creating a single file. Never replace a
// previously delivered image. Write the static selector last so an incomplete
// batch cannot make an unverified asset selectable.
function apply(writes) {
  const created = [], replaced = [], temporary = [];
  try {
    for (const {file, bytes, original} of writes) {
      if (!original) {
        fs.writeFileSync(file, bytes, {flag:'wx'});
        created.push(file);
      } else {
        const tmp = file + '.' + randomUUID() + '.tmp';
        fs.writeFileSync(tmp, bytes, {flag:'wx'});
        temporary.push(tmp);
        check(fs.readFileSync(file).equals(original), 'Catalog changed during validation');
        fs.renameSync(tmp, file);
        replaced.push({file, bytes, original});
      }
    }
  } catch (error) {
    for (const {file, bytes, original} of replaced.reverse()) {
      if (fs.readFileSync(file).equals(bytes)) fs.writeFileSync(file, original);
    }
    for (const file of created) fs.rmSync(file, {force:true});
    throw error;
  } finally {
    for (const file of temporary) fs.rmSync(file, {force:true});
  }
}

export async function extendProductCatalog(manifest, {root = path.resolve(path.dirname(script), '..'), write = false} = {}) {
  root = fs.realpathSync(root);
  const directory = fs.realpathSync(path.dirname(path.resolve(manifest)));
  check(!(directory + path.sep).startsWith(path.join(root,'docs') + path.sep), 'Keep review files outside public docs');
  const batch = JSON.parse(read(manifest, 1_000_000));
  check(batch?.version === 1 && Array.isArray(batch.assets) && batch.assets.length >= 1 && batch.assets.length <= 50,
    'Expected 1–50 explicitly reviewed products per batch');
  const dest = rel => {
    const file = path.resolve(root, rel);
    check(fs.realpathSync(path.dirname(file)) === path.dirname(file), 'Refusing linked catalog directory');
    return file;
  };
  const [catalogFile, sourceFile, codeFile] = [pilot + '/catalog-unlabelled.json', library + '/sources.json', registry]
    .map(name => ({file:dest(name), original:read(dest(name), 8_000_000)}));
  const catalog = JSON.parse(catalogFile.original), sources = JSON.parse(sourceFile.original);
  const code = utf8(codeFile.original), matches = [...code.matchAll(manifestLine)];
  check(catalog.version === 2 && catalog.assets && sources.photos && matches.length === 1, 'Invalid catalog format');
  const rows = JSON.parse(matches[0][1]);
  check(Array.isArray(rows) && rows.every(r => catalog.assets[r.key] && sources.photos[r.key]?.subject === r.subject),
    'Inconsistent product registry');
  const folded = text => text.toLocaleLowerCase('de-AT').replace(/[ -]/g,'');
  const products = new Set(rows.map(r => folded(r.product)));
  const hashes = new Set(Object.values(catalog.assets).map(a => a.sha256));
  const writes = [];
  for (const row of batch.assets) {
    validateReview(row);
    const {key, subject, product, category, sha256} = row;
    const normalized = folded(product);
    check(!Object.hasOwn(catalog.assets,key) && !Object.hasOwn(sources.photos,key) && !products.has(normalized)
      && !hashes.has(sha256), 'Duplicate key, product or image');
    const source = key + '.jpg';
    const bytes = read(path.join(directory, source), 1_500_000);
    check(photoDigest(bytes) === sha256, 'JPEG differs from reviewed bytes');
    const {size} = await normalizeOriginalPhoto(bytes, {reuseNormalizedBytes:true});
    const meta = await sharp(bytes, {limitInputPixels:12_000_000,failOn:'warning'}).metadata();
    check(!meta.comments?.length && bytes.indexOf(Buffer.from([0xff,0xd9])) === bytes.length-2, 'JPEG contains unreviewed metadata');
    const file = key + '-' + sha256 + '.jpg';
    for (const name of [library + '/' + source, pilot + '/' + file]) {
      check(!fs.existsSync(dest(name)), 'An image exists outside the catalog');
      writes.push({file:dest(name),bytes});
    }
    products.add(normalized);
    hashes.add(sha256);
    rows.push({key,subject,product,category});
    // Private author and ownership evidence never enter the public assets.
    const reviewSha256 = photoDigest(JSON.stringify(row, Object.keys(row).sort()));
    sources.photos[key] = {kind:row.kind, subject, source, sourceSha256:sha256, reviewSha256,
      inputWidth:size.width,inputHeight:size.height,...size,bytes:bytes.length,overlays:false};
    catalog.assets[key] = {key,kind:'editorial-illustration',file,sha256,sourceSha256:sha256,
      provenanceSha256:sha256,...size,overlays:false};
  }
  writes.push({...sourceFile,bytes:json(sources)}, {...catalogFile,bytes:json(catalog)},
    {...codeFile,bytes:Buffer.from(code.replace(manifestLine, () => 'const rows = /* reviewed-products-v1 */'+JSON.stringify(rows)+';'))});
  if (write === true) apply(writes);
  return {mode:write === true ? 'applied' : 'dry run',added:batch.assets.length, catalogSize:Object.keys(catalog.assets).length};
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  const args = process.argv.slice(2);
  if (!args.length || args[0] === '--help') console.log(help);
  else {
    check(args.length === 1 || args.length === 2 && args[1] === '--apply', 'Use --help for usage');
    console.log(await extendProductCatalog(args[0], {write:args[1] === '--apply'}));
  }
}
