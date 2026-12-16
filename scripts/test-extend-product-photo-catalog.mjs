import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {extendProductCatalog} from './extend-product-photo-catalog.mjs';
import {photoDigest} from './deal-photo-contract.mjs';

const read = file => JSON.parse(fs.readFileSync(file));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const image = (background, width = 900) => sharp({create:{width,height:500,channels:3,background}}).jpeg().toBuffer();
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'product-growth-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const location = name => path.join(root, name);
  for (const dir of ['scraper','docs/assets/deal-image-pilot','docs/assets/blog/photos','private'])
    fs.mkdirSync(location(dir), {recursive:true});
  write(location('package.json'), {type:'module'});
  const registry = location('scraper/reviewed-product-assets.js');
  const source = fs.readFileSync(new URL('../scraper/reviewed-product-assets.js',import.meta.url), 'utf8');
  // Use only sandbox assets, regardless of how many real entries exist later.
  fs.writeFileSync(registry, source.replace(/^(const rows = .*?\*\/)\[.*\];$/m, '$1[];'));
  const loadRegistry = () => import(pathToFileURL(registry).href+'?'+photoDigest(fs.readFileSync(registry)));
  const catalog = location('docs/assets/deal-image-pilot/catalog-unlabelled.json');
  const photos = location('docs/assets/blog/photos/sources.json');
  const manifest = location('private/review.json');
  write(catalog, {version:2,assets:{existing:{sha256:'c'.repeat(64)}}});
  write(photos, {photos:{existing:{subject:'Bisheriges Motiv'}}});
  const jpeg = await image('beige');
  const row = {key:'plum-cake', product:'Zwetschken Streuselkuchen',category:'essen',
    subject:'Zwetschken Streuselkuchen auf einem Teller',sha256:photoDigest(jpeg), rights:'owned-original',
    rightsEvidence:'private ownership note',reviewedBy:'private reviewer',reviewedAt:'2026-01-02T00:00:00.000Z',
    kind:'generated-editorial-symbol-photo',showsActualProduct:false,approved:true,overlays:false,
    matchesProduct:true,cropChecked:true,revoked:false};
  const jpg = location('private/plum-cake.jpg');
  fs.writeFileSync(jpg,jpeg);
  const run = (assets, apply=true) => {
    write(manifest, {version:1,assets});
    return extendProductCatalog(manifest,{root,write:apply});
  };
  return {location,root,catalog,photos,registry,loadRegistry,run,row,jpeg,jpg};
}

test('dry run and append-only compilation preserve old photos, exact bytes and privacy',async t=>{
  const {root,location,row,jpeg,catalog,photos,registry,loadRegistry,run}=await fixture(t);
  const before = [registry,catalog,photos].map(file=>fs.readFileSync(file));
  assert.deepEqual(await run([row],false),{mode:'dry run',added:1,catalogSize:2});
  assert.deepEqual([registry,catalog,photos].map(file=>fs.readFileSync(file)),before);
  assert.deepEqual(await run([row]),{mode:'applied',added:1,catalogSize:2});
  assert.deepEqual(read(catalog).assets.existing,{sha256:'c'.repeat(64)});
  assert.deepEqual(read(photos).photos.existing,{subject:'Bisheriges Motiv'});
  assert.match(read(photos).photos[row.key].reviewSha256,/^[a-f0-9]{64}$/);
  for (const file of [registry,photos,catalog]) assert.doesNotMatch(fs.readFileSync(file,'utf8'),/private (ownership|reviewer)/);
  assert.deepEqual((await loadRegistry()).REVIEWED_PRODUCT_ASSETS,
    [{key:row.key,subject:row.subject,product:row.product,category:row.category}]);
  fs.copyFileSync(new URL('../scraper/owned-catalog-photos.js',import.meta.url),location('scraper/owned-catalog-photos.js'));
  fs.writeFileSync(location('scraper/deal-image-subject.js'),
    "export {REVIEWED_PRODUCT_ASSETS as ALL_DEAL_IMAGE_ASSETS} from './reviewed-product-assets.js';");
  const {readUnlabelledCatalogPhoto} = await import(pathToFileURL(location('scraper/owned-catalog-photos.js')));
  assert.deepEqual(readUnlabelledCatalogPhoto(root,row.key).bytes,jpeg);
  await assert.rejects(run([row]), /Duplicate/);
  const other = await image('silver');
  fs.writeFileSync(location('private/pear-cake.jpg'),other);
  const next = {...row,key:'pear-cake',product:'Birnen Streuselkuchen',subject:'Birnen Streuselkuchen',sha256:photoDigest(other)};
  await assert.rejects(run([{...next,product:'Zwetschken-Streuselkuchen',subject:'Zwetschken-Streuselkuchen'}]), /Duplicate/);
  await assert.rejects(run([{...next,sha256:row.sha256}]), /Duplicate/);
  assert.equal((await run([next])).catalogSize,3);
  assert.equal((await loadRegistry()).REVIEWED_PRODUCT_ASSETS.length,2);
  assert.deepEqual(readUnlabelledCatalogPhoto(root,row.key).bytes,jpeg);
});

test('rejects unreviewed, revoked, ambiguous and tampered batches before writing',async t=>{
  const {location,run,row,catalog,registry} = await fixture(t);
  const initial = fs.readFileSync(registry);
  for (const changes of [{approved:false},{rights:'merchant-permission'},{revoked:true},{reviewedBy:''},
    {rightsEvidence:''},{reviewedAt:'2999-01-01T00:00:00.000Z'},{cropChecked:false},{overlays:true},
    {showsActualProduct:true},{matchesProduct:false},{kind:'merchant-photo'},{sha256:'a'.repeat(64)},
    {product:'Ausgewählte Produkte',subject:'Ausgewählte Produkte'},
    {product:'Helles Bier',subject:'Helles Bier'},{product:'Kuchen oder Pizza',subject:'Kuchen oder Pizza'},
    {subject:'Anderes Gericht'},
    {product:'Dessert'},{product:'Kuchen\nPizza'},{subject:'<b>Kuchen</b>'},{key:'../../outside'}])
    await assert.rejects(run([{...row,...changes}]));
  await assert.rejects(run([row,{...row,key:'second-item',approved:false}]),/review/);
  assert.equal(fs.existsSync(location('docs/assets/blog/photos/plum-cake.jpg')),false);
  assert.deepEqual(Object.keys(read(catalog).assets),['existing']);
  assert.deepEqual(fs.readFileSync(registry),initial);
});

test('rejects linked input, oversized/small or invalid JPEGs and collisions',async t=>{
  const {location,jpg,row,jpeg,run} = await fixture(t);
  for(const bytes of [Buffer.from('bad'),Buffer.alloc(1_500_001),await image('pink',590),Buffer.concat([jpeg,Buffer.from('private')])]) {
    fs.writeFileSync(jpg,bytes);
    await assert.rejects(run([{...row,sha256:photoDigest(bytes)}]));
  }
  fs.unlinkSync(jpg);
  fs.writeFileSync(location('private/other.jpg'),jpeg);
  fs.symlinkSync(location('private/other.jpg'),jpg);
  await assert.rejects(run([row]),/non-symlink/);
  fs.unlinkSync(jpg);
  fs.writeFileSync(jpg,jpeg);
  const existing = location('docs/assets/blog/photos/plum-cake.jpg');
  fs.writeFileSync(existing,'existing');
  await assert.rejects(run([row]),/outside the catalog/);
  assert.equal(fs.readFileSync(existing,'utf8'),'existing');
});

test('single product must match both fields and caption with no silent variant fallback',async t=>{
  const {run,row,loadRegistry} = await fixture(t);
  await run([row]);
  const {reviewedProductKey,mentionsReviewedProduct} = await loadRegistry();
  const offer = {category:'essen',title:'25 % auf '+row.product,description:'25 % Rabatt auf '+row.product+'.'};
  assert.equal(reviewedProductKey(offer),row.key);
  assert.equal(reviewedProductKey({...offer,title:row.product+' um 2,50 €',description:row.product}),row.key);
  for (const change of [{title:'Nicht auf '+row.product},{description:row.product+' mit Eis'},
    {title:'Vegane Variante '+row.product},{description:'Ausgewählte Gerichte'},{category:'shopping'},
    {description:''},{description:'40 % auf '+row.product},{title:'Gratis '+row.product+' für 9 €'},
    {metaGraphCaption:'Ausverkauft: '+row.product},{title:row.product+' oder Pizza'}]) {
    const changed = {...offer,...change};
    assert.equal(mentionsReviewedProduct(changed),true);
    assert.equal(reviewedProductKey(changed),'');
  }
  assert.equal(mentionsReviewedProduct({title:'Veganer Zwetschken-Streuselkuchen'}),true);
  assert.equal(mentionsReviewedProduct({title:'Blumenkohl'}),false);
  assert.equal(reviewedProductKey({title:'Gratis Kuchen',description:'Gratis Kuchen',category:'essen'}),'');
});

test('simulated catalog can grow past the 300-motif target without touching old entries',async t=>{
  const {run,row,catalog,photos}=await fixture(t);
  const old = read(catalog), source = read(photos);
  for (let n=1;n<300;n++) {
    old.assets['fixture-'+n] = {sha256:photoDigest('fixture-'+n)};
    source.photos['fixture-'+n] = {subject:'Fixture '+n};
  }
  write(catalog,old);
  write(photos,source);
  assert.equal((await run([row])).catalogSize,301);
  const {['plum-cake']:added,...rest} = read(catalog).assets;
  assert.equal(added.sha256,row.sha256);
  assert.deepEqual(rest,old.assets);
  assert.equal(Object.keys(read(photos).photos).length,301);
});
