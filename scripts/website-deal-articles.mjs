import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { load } from 'cheerio';

// Exact editorial matches. A changed offer, venue or period needs a fresh review.
// Extra hashes reviewed on 29 December 2026 cover the same terms and location.
// A different eligibility rule (Napoleon) or year (Burgerista) stays separate.
const reviewed = new Map([
  ['meta-ig-18144789436596678', ['papa-duck-pizza-donnerstag-1plus1-wien', '02111c1dc15cbd5cc878855739e00f3b921fb2259627b102f14e6a212e2aadc9', 'af520098e0680de7507f9843f5d9db685b8212d61248c575741b34fa234e00df']],
  ['joe-omv-current-5044fa7c7e98-299871f8c80c', ['gratis-omv-kaffee', '485c8b9f23fc319ab0d5d81de989cd6c8c4d09e3d3d48e098a9850d8f62dc96d']],
  ['joe-omv-current-5044fa7c7e98-60064851e04f', ['gratis-omv-kaffee', 'd89a0cee834d2cde6f13b46dc9f4ffe911b19635374917e18bbcdfcc267bd727']],
  ['joe-omv-current-5044fa7c7e98-e11d8dffaa96', ['gratis-omv-kaffee', 'ff7fe482de43eba07ff8287c49e550c13a71d1583c31ef5f3c91611225c7fd3b']],
  ['g2-1gkjf0g', ['ikea-westbahnhof-10-euro-gutschein-restaurant-wien', '69300b6b37be9f991623ada287796fc5f4edc7692175ffc3a7d556d39e458519']],
  ['meta-ig-17957451630296459', ['cios-grill-wien-lieferando-super-deals', 'a27567ea53d343ae2fc7fa8775ff61fe8523294ba8b10bee06d2d907f4931c0c', 'fc4b626d202055e1a241f7ef8d74f2e55115e9f032cf032e0e5d34709bdd88a5']],
  ['community:06d5f18b-d95f-41f3-9768-86d3c37f5bc8', ['dahab-doener-1plus1-wien', '59dad7e5cfa2459cae88cd5b9a0a3b8e4bbd57de505aa5474ddd3ab04e8a6fd1']],
  ['g2-15kbyb4', ['vapiano-pastalover-1plus1-wien', 'a88b4415131ea75c8aa8f75fe05a6f37de8053aa20a85ef1eae765fe1be3e673']],
  ['meta-ig-18358319731269651', ['hong-kong-cafe-wien-1-euro-lunch', '618d9e3e9465eb4b97d0fa5ff9a6692d85cc3ad0d902454b40bba4f50e99284b']],
  ['fc4g-1r04rhe', ['moemax-restaurant-burger-donut-wien', 'e145c18a8811625fc8f9dd1daf543a48385f8a346d94053871f94f6e88ad262b']],
  ['fc4g-vqsqje', ['ikea-1-euro-fruehstueck-wien', '08d2518894483edd081fe770c9fede1e2b8b325282e427ae0dae85592602d17b']],
  ['g2-1lfynn6', ['lieferando-neu12-12-euro-gutschein-wien', 'e10263f432a07e65ff466f664e2571a20c185563d51fbac322e0936e94fbff5f']],
  ['meta-ig-18190492012418024', ['abby-smashburger-990-wien-rochusmarkt', 'abf073045f58bfd27dcf464cc94a4470ec7596d2028608fedd60098a9354da26', 'f2cb6065e4611375ef326af441e43fe97d5468015934479d372b3e697eb88aa9']],
  ['power-food-fea2efd7d1c2', ['nordsee-coupons-wien', '09018462349c2393337db8405ae1e4546444f99c0ef18c27d4c0c9f5b1277e20', '116f16e1fc1b46dbda7b423ae68c18ecbc27124e07385933c4e54e70a489ffe1']],
  ['power-food-95f20390bfdc', ['nordsee-coupons-wien', 'b2a461bae591b575c34f80b2b609f332afdeb8cf0c0cf8daf5528ba222278aca', '2a8887bbb46bc366d1b8f82280d5f581377915841727e262206b9c5ba7dc66f4']],
  ['power-food-84e29363984e', ['nordsee-coupons-wien', '6183b1d685f7c72b44c53316e7ffd3ff7470b2657dbefc49eb47cb1bcb873111', '975b96b86bc080d44859755bed5fb2ade1212130880fac5d38a99d8add960aeb']],
  ['power-food-9b26ff9591c7', ['nordsee-coupons-wien', 'b017f670da1fb955a6df7602339250228bb1905aa8bcbb1094e2ab0f963edde8']],
  ['power-food-eca409ce31f3', ['nordsee-coupons-wien', 'ddf0d50aed631cd6934f519aac801b52d1b827380d4dd3b41f62f99aa0e2fce2']],
  ['meta-ig-18100814795657882', ['schueler-doener-waehringer-strasse-1090-wien', 'b6b159d1ff350c2263be50889ebc099521f835da99572f595ec320242b1e1b2a', 'fd5c6ffa334cf84854b110481e2fa3576e9908fbb33e02fa7eed68ccdf03a99a']],
  ['meta-ig-18026012570956740', ['griessinger-wien-griessbrei-mini-bowls', 'f77f21a07f41df3aba56ac8ed7d89e399054dc335b29ed7e7a4de9083b91de40', 'f0b9710a3022bcd44b7c167d2225d1d784d1fdf36e75570e9b751bf395a7f94d']],
  ['merchant-web-c56b9973b478dae84a34', ['pizzeria-conte-pizza-2plus1-wien', 'ded111f244808d7dcb3484e4b997a5832a72f17236b712e8ed2f1653b9f6c821', '82b7395642b04ed825d92479f1a62d07710f1b1450a4bdb6a9176ec12cc379a4']],
  ['meta-ig-18106761872167127', ['nuje-mittagsmenue-espresso-1-euro-wien', '49a8c8e18cef3785ec32c75568b539a0e12befc74ff7d01d77b1fb2b1530de2f']],
  ['merchant-web-fdedf59144b1a8e65648', ['napoleon-gratis-kaffee-querfeld-bonusclub-wien', '357c596a7122105f19cbaa8891110a6ac6074a8316f88e61b7b5ff3ba3df03c9']],
  ['community:c13e41d8-4eef-4ee2-9213-6e91b68e9c94', ['burgerista-westfield-club-menue-wien-donauzentrum', '06e2d0a830286564305f314df76576396597644be3093e958787307b3be92cb4']],
  ['g2-105k1g7', ['haveli-express-20-prozent-abholung-wien-floridsdorf', '8fe00a19cf09928ba3c7aa22b33171d1ed39edde74d557749fce93acc6956ef7']],
  ['instagram-ai-611b93513908', ['dermann-coca-cola-weihnachtstruck-wien-liesing', '57e3d68c0f18d2970f1e5026d59c6fe8c079eb651454899009ce89ed5eeea0d6']],
  ['merchant-web-49c8059038b53973f768', ['schmankerl-braeu-backhuhn-990-wien-simmering', 'aaba6be6c75a89f7393795d28bbf985ac7860460b876741a42e7f4744d85994a', 'fcff934268d59167580c5f3145a2e57341fc143200b210a708acd04c34d19ef6']],
  ['meta-ig-17917596060560167', ['vamos-doener-wien-20-prozent-schwedenplatz', '9a614fcaaea44d5eb9f7103c855f20d5a8f5f5b4eae094222bc7ccde96040665', 'b8a8d8ab7c1f178672b01b6c2fca3ec7f94b20e56ad9d816b5c00fa6b13d8539']],
  ['community:c359a875-171a-4284-935b-232e4071fa9b', ['topf-deckel-fleischmarkt-gratis-suppe-wien', 'a6539b325d531cce739f25b8c75ef8e22f9b3482a09195d7e09bb21bf63355a8']],
  ['meta-ig-17985483531004896', ['freiherz-wien-kinder-essen-gratis-sonntag', '5e3bcaa6146e338d19b2d2ea3b8d37469a4d9947079105d89f133c0378629134']],
  ['meta-ig-18116992763200443', ['hitomi-naschmarkt-1plus1-lachsmaki-wien', '0f7132c5d8f59d0f387bd049bbdb69236cf4aba1ba791c87101b9c13d3236d67', '48fd99748ce8b52e064259f653f37e3badcb0c7870589816a88bd05ef3dc6a35']],
  ['instagram-ai-d0f02774b0df', ['dcip-bistro-pizza-1plus1-wien-favoriten', '91e93aa510adc3f6146b5399c90f9cf2dca9e727d3439c501b4c79d714d3769c', 'cbefcf9d92432a99a26ff07421a9ccda99758bcb95afee5ab8205feac00594e4']],
  ['meta-ig-18135640468834453', ['abra-kebapra-kebab-getraenk-5-euro-wien', '6cf00a9a1db6db87ce31a1e5b75f74789b84453737430595dbb0f9a27c10c1b2', '7ef58d460f2e08b963f1c50b7eeba45f9a662892a156590e426d6d473e3d060f']],
  ['meta-ig-18379885654240780', ['m2-la-romana-pizza-ab-850-wien-meidling', 'd91def4e226be2f8a375a78c6a1523c283dd03ed43a4442ccd3a050319a86b0d']],
  ['meta-ig-18059054681584811', ['panda-eis-fruehstueck-kaffee-wien-ronacher', '1ab26d5e5ccb08da5528f35c94008973367af2175c1b58312fe3003711e75f11']],
  ['meta-ig-17951877888349508', ['smash-king-schueler-dueruem-wien-favoriten', '21b49dd27b62f0d612fcf3e17e5f0307221b0ab4a8733eddbdcfcb51a6139f95']],
  ['merchant-web-ffa1ce705e966323ca5d', ['vienna-sweets-3plus1-wien-neuer-markt', '4681e45374d759f10976205161d2311493ce0d751cc45473c1661b3e910a687f', 'e11988ebafe561dbbc36f538f1972b863879b8763af4cc4e9c43210ac4616ad8']],
  ['fc4g-1f2mc3', ['evo-fitness-wien-seestadt-ruckergasse-eroeffnung', '559163b96bf79777b851d3790724dae20eea32ea8b14f73b0f58bb3ca280ba8f']],
  ['g2-1hlgnly', ['noodle-king-magenta-moments-fruehlingsrollen-wien', '7813d107eccb4655a3757bd6d7875edbc389170aafdde0e3047e327e2cff536d', 'b58be9af02ab46e89fd861fc3337ad7e8a1f046c504eea5c25f4c2c82494f2a9']],
  ['benefit-drei-plus-b23e1ae26ce0bac1', ['padelzone-wien-rabatt-drei', 'ed22271a235756353cca8291893cb21232d3e4620301f31368a481d429b0123f']],
  ['g2-a1l0vd', ['ganesha-10-euro-gutschein-50-euro-wien', '6adc414d3674625f239746875595524f56a503114741e2e9f4176710145b4556']],
  ['g2-3cen4', ['hitomi-francis-10-euro-gutschein-wien', 'fe724eb0df2f208df1981f4b5e8883d2b0bad20cdeeb8b1bd2f9e4be73221b54']],
  ['g2-sfff19', ['alleewirt-schnitzel-1plus1-wien', 'a95b4aa47d90de49995c2b7fffdbad67ef3144fadc484c338b1f57d1c0f17c56']],
  ['g2-171hxsm', ['wiener-riesenrad-1plus1-gutschein', 'e0bb839f965e3c83e94ff69a36e4b2ba3bc0dbfa9d48b06ab429275350c08c82']],
  ['g2-1gbztrr', ['burger-king-crispy-chicken-1plus1-wien', '9f6644c7a1c9a8b1766a3e032a3f9cd171c29315c4e40cbb0384ee3512167b2c']],
]);
const fields = ['brand', 'title', 'description', 'url', 'address', 'location', 'distance', 'validOn', 'validFrom', 'validUntil', 'expires', 'expiryKind'];

export function reviewArticleLinks(deals) {
  const byID = new Map(deals.map(row => [row.id, row]));
  return [...reviewed].flatMap(([id, [slug, ...accepted]]) => {
    const row = byID.get(id);
    if (!row) return [];
    const digest = fingerprintOf(row);
    return accepted.includes(digest) ? [] : [{ id, slug, digest, reason: 'offer-changed' }];
  });
}

function fingerprintOf(deal) {
  return createHash('sha256').update(JSON.stringify(fields.map(key => deal[key] ?? ''))).digest('hex');
}

export function websiteDealArticle(deal, blogDir, now) {
  const match = reviewed.get(deal.id);
  if (!match) return '';
  const [slug, ...expected] = match;
  const fingerprint = fingerprintOf(deal);
  if (!expected.includes(fingerprint)) return '';

  const file = path.join(blogDir, `${slug}.html`);
  if (!fs.existsSync(file)) return '';
  const $ = load(fs.readFileSync(file, 'utf8'));
  const href = `/blog/${slug}.html`;
  if ($('link[rel="canonical"]').attr('href') !== `https://freefinder.at${href}`
    || !$('main .article-body').length || $('.deal-is-expired').length
    || /noindex/i.test($('meta[name="robots"]').attr('content') || '')) return '';
  const expiry = $('main').attr('data-deal-expires');
  if (expiry && !(Date.parse(expiry) > now)) return '';
  return href;
}
