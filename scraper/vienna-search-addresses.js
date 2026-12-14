import { locationKey } from './vienna-location-research.js';

const postcode = /^1(?:0[1-9]|1\d|2[0-3])0$/;
const district = n => Number.isInteger(n) && n >= 1 && n <= 23;
const number = /^[1-9]\d{0,2}[a-z]?(?:-[1-9]\d{0,2}[a-z]?)?(?:\/[1-9]\d{0,2}[a-z]?)?$/i;

function parseAddress(input) {
  if (typeof input !== 'string' || input.length > 130 || /[\p{C}]/u.test(input)) return null;
  let street = input.trim().replace(/ +/g,' ').replace(/[–‑]/g,'-')
    .replace(/(?:^| )(?:Wien|Vienna)$/i,'');
  const code = street.match(/(?:^| )(\d{4})$/)?.[1];
  if (code) {
    if (!postcode.test(code)) return null;
    street = street.slice(0,-4).trimEnd().replace(/,$/,'');
  }
  if (street) {
    const [, name, house] = street.match(/^([\p{L}][\p{L} .’'-]{1,93}[\p{L}]) ([^ ]+)$/u) || [];
    if (!name || !number.test(house) || /^(?:wien|vienna|stand|shop|top|lokal|bezirk|haus|nr|pavillon)$/i.test(name)
      || /\.(?![ -])| -|--/.test(name)) return null;
  }
  return {street,code};
}

// Research queries only. In particular, a nearby address is never merchant,
// website or branch evidence and must not be copied to the directory or map.
function resolve(row,index,allowHint) {
  if (!row || row.conflict || row.reason === 'address-conflict') return '';
  const own = parseAddress(row.address ?? '');
  if (!own) return '';
  const ref = index?.locations?.[row.id];
  const hit = ref && ref.key === locationKey(row) ? ref : null;
  const codes = new Set();
  for (const code of [row.postcode,own.code]) {
    if (code == null || code === '') continue;
    if (typeof code !== 'string' || !postcode.test(code)) return '';
    codes.add(code);
  }
  for (const n of [row.district,row.rotationDistrict,hit?.district]) {
    if (n == null) continue;
    if (!district(n)) return '';
    codes.add(String(1000 + 10*n));
  }
  if (codes.size !== 1) return '';
  const [code] = codes;
  if (own.street) return own.street + ' ' + code + ' Wien';
  if (!allowHint || !hit || !district(hit.district) || !Number.isInteger(hit.distanceCm)
    || hit.distanceCm < 0 || hit.distanceCm > 700 || !Number.isInteger(hit.nextCm)
    || hit.nextCm < Math.max(1200,2*hit.distanceCm)) return '';
  const hint = parseAddress(hit.address);
  return hint?.street && hint.code === code ? hint.street + ' ' + code + ' Wien' : '';
}

export function searchAddress(row,index) {
  return resolve(row,index,true);
}

export function hasDirectoryAddress(row,index) {
  return Boolean(resolve(row,index,false));
}
