import { createHash } from 'node:crypto';

// The programme name and cinema operator differ. Never transfer this
// exception between approvals, even when both refer to the same URL.
const digest = value => createHash('sha256').update(value).digest('hex');
export const cinemaRole = deal => deal.url === 'https://www.drei.at/de/dreiplus/ersparnisse/kinodonnerstag/'
  && deal.brand === 'Cineplexx / Constantin Film';
export const cinemaBinding = deal => digest(JSON.stringify([deal.id, deal.url, deal.brand, deal.originSource, deal.approvedAt,
  deal.title, deal.description, deal.validOn, deal.validFrom, deal.validUntil, deal.expires]));
