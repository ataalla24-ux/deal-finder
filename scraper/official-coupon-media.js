import { load } from 'cheerio';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { extractFoodOffers, foodText } from './power-food-extraction.js';
import { sourceHttpError, sourceFailureFields } from './source-http-policy.js';
import { discoveryRejection } from './deal-discovery-policy.js';
import { reviewedNordseePdfCard } from './coupon-offer-proof.js';
import { allowedRestaurantCouponAsset, reviewedRestaurantCards, MOEMAX_RESTAURANT } from './reviewed-restaurant-coupons.js';

const exec = promisify(execFile);
const HASH = data => crypto.createHash('sha256').update(data).digest('hex');
const ROOT = 'https://www.nordsee.com/at/coupons';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_CARDS = 12;
const NORDSEE_REVIEW = JSON.parse(readFileSync(new URL('../reviews/nordsee-coupon-cards-20261113.json', import.meta.url)));
let nordseeSheet;
const escapes = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function allowedCouponAsset(value, kind) {
  if (allowedRestaurantCouponAsset(value, kind)) return true;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.hostname !== 'www.nordsee.com' || u.port || u.username || u.password || u.hash) return false;
    if (kind === 'pdf') return u.pathname === '/at/coupons/pdf' && !u.search;
    return /^\/assets\/img\/console\/appUser\/news\/\d+_view_at\.(?:png|jpg)$/.test(u.pathname)
      && (!u.search || /^\?v=\d+$/.test(u.search));
  } catch { return false; }
}

export function discoverCouponMedia(html, source, pageUrl = source.url) {
  if (source.couponMedia === 'moemax-reviewed-v1' && pageUrl === MOEMAX_RESTAURANT) {
    const $ = load(html);
    return [...new Set($('a[href]').toArray().map(e => {
      try { return new URL($(e).attr('href'), pageUrl).href; } catch { return ''; }
    }).filter(url => allowedRestaurantCouponAsset(url, 'pdf')))]
      .slice(0, 1).map(url => ({kind:'pdf',url,title:'',format:'reviewed-restaurant-v1'}));
  }
  if (source.couponMedia !== 'nordsee-at-v1' || source.url !== ROOT || pageUrl !== ROOT) return [];
  const $ = load(html);
  const assets = [];
  // Decode the site's JSON string literal as data, never execute page scripts.
  const literal = html.match(/\bvar\s+dati_pagina\s*=\s*JSON\.parse\('((?:[^'\\]|\\.)*)'\)/)?.[1];
  if (literal && literal.length < 500000) {
    try {
      const data = JSON.parse(JSON.parse('"' + literal + '"'));
      for (const entry of Object.values(data.promo || {}).slice(0, 40)) {
        if (typeof entry?.img?.detail!=='string' || typeof entry.title!=='string') continue;
        if (entry.date_expire!=null && typeof entry.date_expire!=='string') continue;
        let url;
        try { url = new URL(entry.img.detail, ROOT).href; } catch { continue; }
        if (allowedCouponAsset(url, 'image') && foodText(entry.title))
          assets.push({ kind:'image', url, title:foodText(entry.title), metadataExpiry:entry.date_expire?.slice(0,10) || '' });
      }
    } catch { /* A changed/invalid schema cannot produce trusted image URLs. */ }
  }
  if ($('a[href]').toArray().some(e => {
    try { return new URL($(e).attr('href'), ROOT).href === ROOT + '/pdf'; } catch { return false; }
  })) assets.push({kind:'pdf',url:ROOT + '/pdf',title:''});
  return assets.filter((a,i) => assets.findIndex(b=>a.url===b.url)===i
    && !assets.some(b=>a.url===b.url && (a.title!==b.title || a.metadataExpiry!==b.metadataExpiry)));
}

export async function fetchCouponAsset(asset, options = {}) {
  if (!allowedCouponAsset(asset.url, asset.kind)) throw new Error('untrusted-coupon-asset');
  const response = await (options.fetch || fetch)(asset.url, {
    redirect:'manual', signal:AbortSignal.timeout(12000),
    headers:{'user-agent':'FreeFinder/1.0 (+https://freefinder.at)'},
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw sourceHttpError(response.status, response.headers.get('retry-after'));
  }
  const type = response.headers.get('content-type') || '';
  if (!(asset.kind === 'pdf' ? /application\/pdf/i : /image\/(?:jpeg|png)/i).test(type)
    || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('coupon-type-or-size-limit');
  }
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) { await reader.cancel(); throw new Error('coupon-size-limit'); }
    chunks.push(value);
  }
  const data = Buffer.concat(chunks);
  const valid = asset.kind === 'pdf' ? data.subarray(0,5).toString() === '%PDF-'
    : data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || data[0] === 255 && data[1] === 216;
  if (!valid) throw new Error('coupon-signature-mismatch');
  return data;
}

function remainingTime(runtime) {
  const remaining = runtime.deadline-runtime.now();
  if (remaining <= 0) throw new Error('coupon-ocr-total-time-limit');
  return remaining;
}

async function run(command, args, runtime, options = {}) {
  const timeout = Math.min(20000,remainingTime(runtime));
  try {
    const result = await runtime.execute(command,args,{maxBuffer:1024*1024,
      env:{...process.env,OMP_THREAD_LIMIT:'1',LC_ALL:'C'},...options,timeout});
    remainingTime(runtime);
    return result;
  } catch (error) {
    remainingTime(runtime);
    throw error;
  }
}

function cardDimensions(width,height) {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width*height<=6000000
    && width>=400 && height>=350 && width/height>=1 && width/height<=1.15;
}

export function parsePdfImageList(text, pages = 2, onLayout) {
  // Keep the original bounds on ALL extracted objects, including decoration
  // and masks. Never split a page into guessed regions or renumber coupons.
  const lines = text.split('\n').map(line=>line.trim())
    .filter(line=>line && !/^(?:page\s+num\s+type\s+width\s+height\b.*|-+)$/.test(line));
  const layout = {pages,objects:lines.length,skipped:[]};
  const fail = (reason,message='unsupported-coupon-pdf-layout') => {
    onLayout?.({...layout,reason});
    throw new Error(message);
  };
  if (!lines.length || lines.length>MAX_CARDS) fail(lines.length ? 'object-limit' : 'no-images');
  let pixels=0;
  const rows=[];
  for (const [index,line] of lines.entries()) {
    const match = line.match(/^(\d+)\s+(\d+)\s+(image|mask|smask)\s+(\d+)\s+(\d+)(?:\s|$)/);
    if (!match) fail('malformed-row');
    const [,p,n,type,w,h] = match;
    const page=Number(p),width=Number(w),height=Number(h);
    const previous=rows.at(-1);
    if (Number(n)!==index || page<(previous?.page ?? 1) || page>pages) fail('invalid-order');
    // Keep even discarded objects within the maximum possible side lengths
    // of a supported card (6 MP, width/height from 1 to 1.15).
    if (width<1 || height<1 || width*height>6000000
      || width>Math.sqrt(6000000*1.15) || height>Math.sqrt(6000000)) fail('object-size');
    pixels+=width*height;
    if (pixels>24000000) fail('pixel-limit','coupon-pdf-pixel-limit');
    if (type!=='image' && (previous?.type!=='image' || previous.page!==page)) fail('orphan-mask');
    rows.push({page,index,type,width,height});
  }
  // pdfimages emits the mask immediately after its image. Neither the
  // unmasked pixels nor the mask are evidence of the visible terms.
  const cards=rows.filter(row=>row.type==='image' && cardDimensions(row.width,row.height)
    && !['mask','smask'].includes(rows[row.index+1]?.type));
  layout.skipped=rows.filter(row=>!cards.includes(row));
  if (!cards.length) fail('no-individual-cards');
  onLayout?.(layout);
  return cards;
}

async function ocrCard(file, dir, index, runtime, expected) {
  const {stdout:probe} = await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',file],runtime);
  const {width,height} = JSON.parse(probe).streams?.[0] || {};
  if (!cardDimensions(width,height) || expected && (expected.width!==width || expected.height!==height))
    throw new Error('unsupported-coupon-image-layout');
  // Hash every decoded pixel, including prices, quantities, dates and fine
  // print. PDF CreationDate and PNG compression cannot identify an offer.
  // Bit-exact integer decoding also avoids platform-specific JPEG IDCT choices.
  const {stdout:pixels} = await run('ffmpeg',[
    '-hide_banner','-loglevel','error','-threads','1','-flags','+bitexact','-idct','simple',
    '-i',file,'-sws_flags','+bitexact+accurate_rnd','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1',
  ],runtime,{maxBuffer:18000000,encoding:'buffer'});
  if (pixels.length !== width*height*3) throw new Error('coupon-pixel-decode-mismatch');
  const pixelSha256 = HASH(Buffer.concat([Buffer.from(`RGB24:${width}x${height}:`),pixels]));
  // This layout is opt-in for NORDSEE's individual coupon cards only. Never
  // crop an arbitrary multi-offer page and join prices from different cards.
  const areas = {
    footer:'crop=iw*0.68:ih*0.38:iw*0.32:ih*0.62,format=gray,negate',
    benefit:'crop=iw*0.23:ih*0.20:iw*0.08:ih*0.08,format=gray',
    discount:'crop=iw*0.35:ih*0.30:iw*0.65:ih*0.38,format=gray',
    side:'crop=iw*0.13:ih*0.50:0:ih*0.28,transpose=1,format=gray,negate',
  };
  const result = {};
  for (const [name,filter] of Object.entries(areas)) {
    const output = path.join(dir,`${index}-${name}.png`);
    await run('ffmpeg',['-hide_banner','-loglevel','error','-threads','1','-i',file,'-vf',filter,'-frames:v','1',output],runtime);
    const {stdout} = await run('tesseract',[output,'stdout','-l','deu+eng','--psm',name==='discount'?'11':'6'],runtime);
    result[name] = stdout.trim().slice(0,8000);
  }
  remainingTime(runtime);
  return {...result,pixelSha256};
}

// The Austrian CPDF sheet has twelve separate draws and three alpha
// channels. pdfimages would extract fifteen files and expose hidden RGB.
// For this exact one-page template only, render the twelve visible draws
// directly, retaining the original list indices. Never render an inferred grid.
function nordseeDraws(asset, data, list, pages) {
  if (asset.url !== ROOT + '/pdf' || pages !== 1 || data.length > MAX_BYTES || data.length < 940) return;
  // Pin catalog, resource bindings, page and compressed placement operators.
  // Object 5 (creation date) and the actual campaign pixels change per issue.
  if (HASH(Buffer.concat([data.subarray(0,473),data.subarray(622,940)])) !==
      '6b3f91cf9a6647e7a20ea70bb24e38e7ca4475d10d3c8f929515552ba819a7dc') return;
  const xref = data.lastIndexOf('\nxref\n') + 1;
  if (xref < 940 || data.length - xref > 1024) return;
  const trailer = data.subarray(xref).toString('latin1');
  if (!/^xref\n0 23\n0000000000 65535 f \n(?:\d{10} 00000 n \n){22}trailer\n<<\n\/Size 23\n\/Root 1 0 R\n\/Info 5 0 R\n\/ID\[<[a-f\d]{32}><[a-f\d]{32}>\]\n>>\nstartxref\n\d+\n%%EOF\n$/i.test(trailer)
      || Number(trailer.split('startxref\n')[1].split('\n')[0]) !== xref) return;
  const offsets = Array.from(trailer.matchAll(/(\d{10}) 00000 n /g), m=>Number(m[1]));
  if (offsets.slice(0,8).join() !== '9,74,120,436,473,622,725,940') return;
  offsets.push(xref);
  const headers = [];
  for (let i=7;i<22;i++) {
    const obj = data.subarray(offsets[i],offsets[i+1]);
    const split = obj.subarray(0,320).indexOf('/Length ');
    if (split < 0 || offsets[i+1] > xref) return;
    const length = obj.subarray(split,split+40).toString('latin1').match(/^\/Length (\d{1,7})>>\nstream\n/);
    if (!length || obj.subarray(split+length[0].length+Number(length[1])).toString('latin1') !== '\nendstream\nendobj\n') return;
    headers.push(obj.subarray(0,split));
  }
  // Pin all dimensions, filters, colour spaces and mask associations too.
  if (HASH(Buffer.concat(headers)) !== '8476fb9789cc7c7601d4acd0b04c1fca35d84dfcba8a7b553d0b256649ad5b71') return;
  const entries = list.trim().split('\n').slice(2);
  if (entries.length !== 15) return;
  const ids = [9,9,11,11,12,14,14,15,16,17,18,19,20,21,22];
  const draws = [];
  const scale = 349/72;
  let pixels=0;
  for (const [index,line] of entries.entries()) {
    const [page,n,type,w,h,,,,,,id,gen] = line.trim().split(/\s+/);
    const mask = [1,3,6].includes(index);
    if (page!=='1' || Number(n)!==index || type!==(mask?'smask':'image')
        || Number(id)!==ids[index] || gen!=='0'
        || Number(w)!==(index===4?1304:800) || Number(h)!==(index===4?1206:740)) return;
    pixels+=w*h;
    if (pixels>24000000) return;
    if (mask) continue;
    // Outward rounding includes the entire printed card and no neighbours.
    const left=[39.75,212.25,384.75][draws.length%3];
    const bottom=[657.54,497.415,337.29,177.165][Math.floor(draws.length/3)];
    const x=Math.floor(left*scale);
    const y=Math.floor((841.89-bottom-(index===4?152.6:152.625))*scale);
    const width=Math.ceil((left+165)*scale)-x;
    const height=Math.ceil((841.89-bottom)*scale)-y;
    if (!cardDimensions(width,height)) return;
    draws.push({index,x,y,width,height});
  }
  if (draws.length<=MAX_CARDS && draws.reduce((n,r)=>n+r.width*r.height,0)<=24000000) return draws;
}

async function renderNordseeDraws(draws,dir,file,runtime) {
  const files=[];
  for (const row of draws) {
    const base = 'visible-'+row.index;
    await run('pdftoppm',['-f','1','-l','1','-singlefile','-png','-r','349',
      '-x',String(row.x),'-y',String(row.y),'-W',String(row.width),'-H',String(row.height),
      file,path.join(dir,base)],runtime);
    files.push({name:base+'.png',index:row.index,expected:row});
  }
  return files;
}

export async function readCouponAsset(asset, data, options = {}) {
  if (asset.format === 'reviewed-restaurant-v1')
    return reviewedRestaurantCards({...asset, sha256: HASH(data)});
  if (process.env.COUPON_TOOLS_AVAILABLE === '0') throw new Error('coupon-tools-unavailable');
  const now = options.now || Date.now;
  const runtime = {now,deadline:now()+180000,execute:options.execute || exec};
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'freefinder-coupon-'));
  try {
    const file = path.join(dir, asset.kind === 'pdf' ? 'input.pdf' : 'input.image');
    await fs.writeFile(file,data);
    let files;
    if (asset.kind === 'pdf') {
      const {stdout:info} = await run('pdfinfo',[file],runtime);
      const pages=Number(info.match(/^Pages:\s+([12])\s*$/m)?.[1]);
      if (!pages) throw new Error('coupon-pdf-page-limit');
      const {stdout:list} = await run('pdfimages',['-f','1','-l','2','-list',file],runtime);
      const draws = nordseeDraws(asset,data,list,pages);
      if (draws) {
        options.onPdfLayout?.({pages,objects:15,skipped:[],compositedMasks:3,renderedCards:draws.length});
        files = await renderNordseeDraws(draws,dir,file,runtime);
      } else {
        let objects;
        const rows = parsePdfImageList(list,pages,layout=>{
          objects=layout.objects;
          options.onPdfLayout?.(layout);
        });
        await run('pdfimages',['-f','1','-l','2','-png','-j',file,path.join(dir,'card')],runtime);
        const names = (await fs.readdir(dir)).filter(f=>f.startsWith('card-')).sort();
        if (names.length!==objects || names.some((name,i)=>!/^card-\d{3}\.(?:png|jpg)$/.test(name) || Number(name.slice(5,8))!==i))
          throw new Error('coupon-pdf-extraction-mismatch');
        files = rows.map(row=>({name:names[row.index],index:row.index,expected:row}));
      }
    } else files = [{name:'input.image',index:0}];
    const cards = [];
    for (const {index,name,expected} of files) {
      const cardFile = path.join(dir,name);
      cards.push({...await ocrCard(cardFile,dir,index,runtime,expected),index,sha256:HASH(await fs.readFile(cardFile))});
    }
    remainingTime(runtime);
    return cards;
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
}

export function couponCardOffer(card, asset, source, now = new Date()) {
  const original = parseCouponCardOffer(card,asset,source,now);
  // A legible scan is not independent proof. Compare it to the full visible
  // card when a transcription exists. Never override a blocked/unsafe reading.
  if (!original.deal && !['coupon-terms-unreadable','coupon-benefit-unreadable',
    'coupon-product-unreadable','coupon-quantity-unreadable'].includes(original.reason)) return original;
  if (source.couponMedia !== 'nordsee-at-v1' || source.url !== ROOT
      || !allowedCouponAsset(asset.url,asset.kind) || !asset.url.startsWith('https://www.nordsee.com/')
      || !/^[a-f0-9]{64}$/.test(card.pixelSha256 || '')) return original;
  if (asset.kind==='pdf' && asset.url===ROOT+'/pdf') {
    nordseeSheet ??= JSON.parse(readFileSync(new URL('../reviews/nordsee-coupon-cards-20261216.json', import.meta.url)));
  }
  const sheet = asset.kind==='pdf' && asset.url===nordseeSheet?.assetUrl && nordseeSheet.cards.find(c=>
    c.index===card.index && c.pixelSha256===card.pixelSha256);
  const independent = !sheet && original.deal && reviewedNordseePdfCard(asset,card,now);
  const review = sheet ? nordseeSheet : independent || NORDSEE_REVIEW;
  const reviewed = sheet || independent || NORDSEE_REVIEW.cards.find(c=>c.pixelSha256 === card.pixelSha256);
  if (!reviewed) return original;
  const recovered = parseCouponCardOffer({...card,footer:reviewed.footer,benefit:reviewed.benefit,
    discount:reviewed.discount,side:reviewed.side},asset,source,now,reviewed.foodLabel);
  if (original.deal && (!recovered.deal || recovered.deal.id !== original.deal.id
      || recovered.deal.evidence.contentHash !== original.deal.evidence.contentHash
      || recovered.deal.validUntil !== original.deal.validUntil))
    return {reason:'coupon-review-content-mismatch'};
  if (recovered.deal) {
    recovered.deal.evidence.extractionMethod = 'official-reviewed-coupon-card';
    recovered.deal.evidence.media.ocr = {footer:card.footer,benefit:card.benefit,discount:card.discount,side:card.side};
    recovered.deal.evidence.media.review = {pixelSha256:card.pixelSha256,couponCode:reviewed.couponCode,
      reviewedAt:review.reviewedAt,sourceUrl:review.sourceUrl,
      footer:reviewed.footer,benefit:reviewed.benefit,discount:reviewed.discount,side:reviewed.side,
      ...(reviewed.foodLabel ? {foodLabel:reviewed.foodLabel} : {})};
  }
  return recovered;
}

function parseCouponCardOffer(card, asset, source, now, reviewedFoodLabel = '') {
  if (source.couponMedia === 'moemax-reviewed-v1' && asset.format === 'reviewed-restaurant-v1'
      && card.format === 'reviewed-restaurant-v1') {
    const html = `<article class="coupon"><h2>${escapes(card.title)}</h2><p>${escapes(card.footer)}</p></article>`;
    const parsed = extractFoodOffers(html, {...source, mediaOnly:false, selector:'.coupon'}, {now,pageUrl:source.url});
    const deal = parsed.deals[0];
    if (!deal) return {reason:parsed.rejected[0]?.reason || 'coupon-not-an-offer'};
    deal.evidence.extractionMethod = 'official-reviewed-coupon-document';
    deal.evidence.media = {url:asset.url,kind:asset.kind,sha256:asset.sha256,index:card.index,cardSha256:card.sha256};
    deal.evidence.restaurantLocations = {sourceUrl:card.locationSource,addresses:card.locations};
    deal.reviewRequired = true;
    deal.missingFields = [...new Set([...deal.missingFields,'Gutschein und teilnehmende Wiener Restaurants vor Veröffentlichung prüfen'])];
    return {deal};
  }
  const exclusion = discoveryRejection({title:asset.title || '',description:[card.footer,card.benefit,card.discount,card.side].join(' ')});
  if (exclusion) return {reason:exclusion};
  const footer = foodText(card.footer);
  // No inferred year, missing terms, unreadable territory or document-wide date.
  if ((footer.match(/Gültig bis/gi) || []).length>1 || (footer.match(/\b\d{1,2}\.\d{1,2}\.20\d{2}\b/g) || []).length>1)
    return {reason:'coupon-ambiguous-terms'};
  if (!/Gültig bis \d{1,2}\.\d{1,2}\.20\d{2}/i.test(footer)
    || !/in allen teilnehmenden Restaurants in Österreich/i.test(footer)
    || !/Nicht gültig an Autobahnraststätten/i.test(footer)) return {reason:'coupon-terms-unreadable'};
  const benefitText = foodText(card.benefit);
  const discountText = foodText(card.discount);
  const bogo = /\b1\s*\+\s*1\b/.test(benefitText) && /GRATIS/i.test(benefitText);
  const percent = discountText.match(/\bMEHR ALS\s+([1-9]\d?)\s*%\s+RABATT\b/i);
  const benefit = bogo ? '1+1 gratis' : percent && Number(percent[1])<=90 && /RABATT/i.test(discountText)
    ? `${/mehr als/i.test(discountText) ? 'Mehr als ' : ''}${percent[1]} % Rabatt` : '';
  if (!benefit) return {reason:'coupon-benefit-unreadable'};
  const lines = String(card.footer).split(/\n/).map(foodText).filter(Boolean);
  const productStart = lines.findIndex(line=>/fisch|fish|lachs|schollen|garnelen|menü|mix-box/i.test(line));
  const product = productStart<0 ? '' : foodText(lines.slice(productStart).join(' ').split(/Gültig bis/i)[0]);
  if (!product || product.length>180) return {reason:'coupon-product-unreadable'};
  if (/softdrink/i.test(product) && !/softdrink\s+\d+(?:[,.]\d+)?\s*l\b/i.test(product))
    return {reason:'coupon-quantity-unreadable'};
  const title = `${product}: ${benefit}`;
  // Price badges with superscript cents are deliberately NOT converted to a
  // purchase price. Keep conditions and raw OCR as evidence for human review.
  const prefix = lines.slice(0,productStart).join(' ');
  if (/nur|nicht|kauf|bestell|ausgenommen|mitglied|mindest|pfand/i.test(prefix)) return {reason:'coupon-condition-before-product'};
  const conditions = footer.slice(footer.search(/Gültig bis/i));
  const side = foodText(card.side);
  const text = `${reviewedFoodLabel || 'Gutschein'}. ${conditions}${/zzgl|pfand|eur|€|ausgenommen|nicht|nur/i.test(side) ? ' '+side : ''}`;
  const html = `<article class="coupon"><h2>${escapes(title)}</h2><p>${escapes(text)}</p></article>`;
  const parsed = extractFoodOffers(html,{...source,selector:'.coupon'},{now,pageUrl:ROOT});
  const deal = parsed.deals[0];
  if (!deal) return {reason:parsed.rejected[0]?.reason || 'coupon-not-an-offer'};
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'}).format(now);
  if (asset.metadataExpiry && (asset.metadataExpiry < today || asset.metadataExpiry!==deal.validUntil))
    return {reason:'coupon-metadata-date-conflict'};
  deal.evidence.extractionMethod = 'official-coupon-local-ocr';
  deal.evidence.media = {url:asset.url,kind:asset.kind,sha256:asset.sha256,index:card.index,
    cardSha256:card.sha256,
    ocr:{footer:card.footer,benefit:card.benefit,discount:card.discount,side:card.side}};
  deal.qualityScore = 68;
  deal.category = 'essen';
  deal.logo = '🍽️';
  deal.reviewRequired = true;
  deal.missingFields = [...new Set([...deal.missingFields,'OCR: Produkt, Mengen, Coupon und Filialteilnahme prüfen'])];
  return {deal};
}

export async function extractCouponMediaOffers(html, source, options = {}) {
  const now = options.now || new Date();
  const assets = discoverCouponMedia(html,source,options.pageUrl);
  const result = {deals:[],rejected:[],assets:[]};
  const pdf = assets.filter(a=>a.kind==='pdf');
  const images = assets.filter(a=>a.kind==='image');
  let selected = pdf.length ? pdf : images.slice(0,6);
  // Reverification always requires the original, still-linked asset. A fresh
  // collection after a PDF layout failure may use ONE linked image instead,
  // never in addition to the PDF. The printed terms are still mandatory.
  let fallback;
  if (options.assetUrl) selected = assets.filter(a=>a.url===options.assetUrl);
  else if (source.retryCouponImage && source.couponMedia==='nordsee-at-v1') {
    const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'}).format(now);
    const current = images.filter(a=>!a.metadataExpiry || /^\d{4}-\d{2}-\d{2}$/.test(a.metadataExpiry) && a.metadataExpiry>=today);
    if (current.length) {
      selected=[current[Math.floor(Date.parse(today)/86400000)%current.length]];
      fallback={reason:'previous-pdf-layout',eligibleImages:current.length};
    } else selected=pdf;
  }
  for (const asset of selected) {
    const diagnostics = fallback ? {fallback} : {};
    try {
      if (!options.readAsset && asset.format !== 'reviewed-restaurant-v1' && process.env.COUPON_TOOLS_AVAILABLE === '0') throw new Error('coupon-tools-unavailable');
      const data = await (options.fetchAsset || fetchCouponAsset)(asset);
      const bound = {...asset,sha256:HASH(data)};
      const cards = await (options.readAsset || readCouponAsset)(bound,data,{
        onPdfLayout:layout=>{ diagnostics.pdfLayout=layout.reason==='object-limit' && layout.objects===15
          ? {...layout,checkedComposite:true} : layout; },
      });
      if (cards.length > MAX_CARDS) throw new Error('coupon-card-limit');
      for (const card of cards) {
        const offer = couponCardOffer(card,bound,source,now);
        if (offer.deal) result.deals.push(offer.deal);
        else result.rejected.push({url:asset.url,index:card.index,reason:offer.reason});
      }
      result.assets.push({url:asset.url,kind:asset.kind,status:'ok',bytes:data.length,cards:cards.length,sha256:bound.sha256,...diagnostics});
    } catch (error) {
      // The scheduler already retries a failed root page after its normal
      // backoff. Preserve that failure and its Retry-After across deferred runs.
      if (error.message==='coupon-tools-unavailable') {
        diagnostics.retryOnNextEligibleRun = true;
        diagnostics.missingPackages = (process.env.COUPON_TOOLS_MISSING || '').split(' ')
          .filter(p=>/^(ffmpeg|poppler-utils|tesseract-ocr(?:-deu|-eng)?)$/.test(p));
      }
      result.assets.push({url:asset.url,kind:asset.kind,status:['coupon-tools-unavailable','coupon-document-needs-review'].includes(error.message) ? 'deferred' : 'error',error:error.message,...sourceFailureFields(error),...diagnostics});
      if ([401,403,429].includes(error.status || error.httpStatus) || /HTTP (401|403|429)/.test(error.message)) break;
    }
  }
  return result;
}
