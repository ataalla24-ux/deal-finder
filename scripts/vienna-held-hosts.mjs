// Optional local diagnostic. Never use as a workflow summary or a release list.
// Run from the repository root with --csv to print public hostnames only.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { siteHost } from '../scraper/centre-merchant-pages.js';
import { cityPages } from '../scraper/vienna-official-categories.js';
import { reservationGroups } from '../scraper/vienna-reservation-status.js';

export function listHeldHosts(ledger, merchants, city = cityPages) {
  const { held, assigned, counts } = reservationGroups(ledger);
  const origins = new Map();
  function add(url, source) {
    let host;
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return;
      host = siteHost(url);
    } catch { return; }
    if (!/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(host)
        || /\.(?:localhost|local|internal|test|invalid|example)$/.test(host)) return;
    const hash = createHash('sha256').update(host).digest('hex');
    if (!held.has(hash) || origins.has(host)) return;
    origins.set(host, {host, source, bound: assigned.has(hash)});
  }
  for (const item of merchants) add(item.website, 'Händlerverzeichnis');
  for (const lane of ['websites', 'offers', 'sitemaps']) {
    for (const url of Object.keys(ledger[lane] || {})) add(url, 'Website-Beleg');
  }
  for (const item of city) add(item.url, 'Stadtseite');
  return {
    counts: {...counts, distinctHosts: held.size, mapped: origins.size, unknown: held.size - origins.size},
    rows: [...origins.values()].sort((a,b) => a.host.localeCompare(b.host)),
  };
}

export function asCsv(rows) {
  return ['Host,Zuordnung,Sperrgrund,Prüfschritt', ...rows.map(({host,source,bound}) => [
    host, source,
    bound ? 'Abschluss ausständig' : 'Reservierung ohne zugeordnetes Zeitfenster',
    bound ? 'Privaten Abschlussbeleg für das Zeitfenster prüfen. Wartefrist einhalten.'
      : 'Ursprüngliche Reservierung und authentifizierten Beleg abgleichen. Ohne Beleg gesperrt lassen.',
  ].join(','))].join('\r\n') + '\r\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const { rows, counts } = listHeldHosts(read('source-state/vienna-daily.json'),
    read('reviews/vienna-merchant-directory.json').merchants);
  if (process.argv[2] === '--csv') process.stdout.write(asCsv(rows));
  else console.log(JSON.stringify(counts));
}
