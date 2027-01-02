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

// Snapshot reviewed against the merchants' conditions on 30 December 2026.
// A review deadline limits our publication, never the validity of the offer.
const viennaListings = new Map([
  ['wien-20261230-mak', {
    digest: "11901b4e4acd28a58cecf665c55289973d035422220acc247930fc2a7da2da31",
    category: "kultur",
    previousSnapshot: { category: "kultur", digest: "a66993e5a6b15c4672c5cdea4f5c03d464e52f6496bb4671e4f8c7b87741cacd" },
    rawType: "gratis",
    calendar: {"label":"1. Jänner · 11.15 Uhr","title":"Neujahrskonzert im MAK mitverfolgen","note":"Im Pyjama oder im festlichen Outfit sind Übertragung und Ausstellungen gratis. Begrenzte Plätze.","days":["2027-01-01"]},
  }],
  ['wien-20261230-sivananda', {
    digest: "c242d8776aaf8bdca6589d5fea59be616ec174487ab78e12bd10f6c06364c461",
    category: "fitness",
    rawType: "gratis",
    calendar: {"label":"7., 14. und 21. Jänner · 19.30 Uhr","title":"Einmal gratis Yoga bei Sivananda","note":"90 Minuten für Einsteiger in der Prinz-Eugen-Straße. Vorab anmelden und eine Matte oder ein großes Handtuch mitbringen.","days":["2027-01-07","2027-01-14","2027-01-21"],"endTimes":{"2027-01-07":"21:00","2027-01-14":"21:00","2027-01-21":"21:00"}},
  }],
  ['wien-20261230-free-friday', {
    digest: "9cd1e11feb70513d45255ddfac2b9ff3d8a5a1097363dce32a603c1e7d1edefb",
    category: "kultur",
    previousSnapshot: { category: "kultur", digest: "c56193541c60efdf3ade8758535f56ee81ed767956eb165c3bbe962265c7d799" },
    rawType: "gratis",
    calendar: {"label":"15. Jänner · 18–21 Uhr","title":"Gratis ins Obere Belvedere","note":"Du brauchst ein kostenloses Zeitfensterticket. Die Buchung beginnt am 8. Jänner um 9 Uhr.","days":["2027-01-15"],"endTimes":{"2027-01-15":"21:00"}},
  }],
  ['wien-20261230-doebling', {
    digest: "48bbd286f3573e7c4b1cc0e94c0a362d6ec9778a2a649228350c00d7f7d47978",
    category: "kultur",
    previousSnapshot: { category: "events", digest: "dd61bd43ca7ecbdc1f09721bce71fc19fce020b4a93ebd5aecdc2ad715cd2cdc" },
    rawType: "gratis",
    calendar: {"label":"16. Jänner · 11–12 Uhr","title":"Neujahrskonzert in der Villa Wertheimstein","note":"Freier Eintritt ins Bezirksmuseum Döbling. Du brauchst keine Anmeldung.","days":["2027-01-16"],"endTimes":{"2027-01-16":"12:00"}},
  }],
  ['wien-20261230-gemaeldegalerie', {
    digest: "b97467c4240d7739997aec86caff9169b4f5ec6c55fb5dff637fda12a95efda7",
    category: "kultur",
    rawType: "gratis",
    calendar: {"label":"21.–24. Jänner","title":"Gratis in die Gemäldegalerie am Schillerplatz","note":"Beim Rundgang der Akademie ist der Eintritt am Donnerstag von 16 bis 22 Uhr und Freitag bis Sonntag von 10 bis 18 Uhr frei.","days":["2027-01-21","2027-01-22","2027-01-23","2027-01-24"],"endTimes":{"2027-01-21":"22:00","2027-01-22":"18:00","2027-01-23":"18:00","2027-01-24":"18:00"}},
  }],
  ['wien-20261230-winterfest', {
    digest: "2136fe5646dd39eb8658756409996df38976e58433df6ae702dc51eea85822ac",
    category: "kultur",
    previousSnapshot: { category: "events", digest: "ae757a0eb665b292d99d1d3461a4976980f04aed071bd8ba38d68c50d00d200f" },
    rawType: "gratis",
    calendar: {"label":"22. Jänner · ab 16 Uhr","title":"Winterfest im Belvedere 21","note":"Lesung, Konzert und DJ-Set bei freiem Eintritt. Kein Zeitfensterticket nötig.","days":["2027-01-22"]},
  }],
  ['meta-ig-18088040273394961', {
    digest: "f7fd088cded4fe2d4dbc56d761623783ed0e34397f6051df1d34e388b391dbb5",
    category: "kaffee",
    rawType: "rabatt",
    title: "30 % auf alle Desserts an Silvester",
    description: "Bei Six Seven Coffee gibt es laut Ankündigung am 31. Dezember 2026 auf alle Desserts 30 % Rabatt. Eine eigene Aktionsuhrzeit nennt das Café nicht. Prüfe vor dem Besuch die Silvesteröffnungszeiten.",
    location: "Reinprechtsdorfer Straße 25, 1050 Wien",
    brand: "Six Seven Coffee",
    calendar: {"label":"31. Dezember","title":"30 % auf alle Desserts bei Six Seven Coffee","note":"Nur an Silvester in der Reinprechtsdorfer Straße 25. Öffnungszeiten vor dem Besuch prüfen.","days":["2026-12-31"]},
  }],
  ['vienna-official-ebbf5dcaaaf37a9ba16f', {
    digest: "bfea17ed5d1c1407133aee0b4ad46be7c43f46cebf6bf8fdf68a8053e23a4f20",
    category: "kultur",
    rawType: "gratis",
    title: "Freier Eintritt in die geöffneten Ausstellungssäle",
    description: "Am Sonntag, 3. Jänner 2027, ist der Eintritt von 9 bis 17 Uhr für alle frei. Die Säle zum Dreißigjährigen Krieg und zu Maria Theresia sind wegen Sanierung geschlossen. Für Wochenendführungen brauchst du ein eigenes Ticket um 4 €, ermäßigt 2,50 €.",
    location: "Arsenal 1, 1030 Wien",
    guide: "gratis-museen-wien-erster-sonntag",
    calendar: {"label":"3. Jänner · 9–17 Uhr","title":"Freier Eintritt ins Heeresgeschichtliche Museum","note":"Arsenal 1, 1030 Wien. Einzelne Säle sind gesperrt. Führungen kosten extra.","days":["2027-01-03"],"endTimes":{"2027-01-03":"17:00"}},
  }],
  ['gs-648929', {
    digest: "d997b84ba64160bc12a78b9ba6b72bc21563aa6858a06c0921d7a49515de6225",
    category: "shopping",
    rawType: "rabatt",
    title: "27 € Rabatt ab 129 € mit HEY2027 bei CHRIST",
    description: "Bei CHRIST.at bis 3. Jänner 2027 am gekennzeichneten Artikel auf die Neujahrsaktion achten. Ab 129 € Einkaufswert im Warenkorb HEY2027 eingeben. Nur für die Aktionsauswahl. Andere Angebote, Auszahlung, nachträgliche Verrechnung und Rückvergütung sind ausgeschlossen.",
    location: "Online in Österreich · Lieferung nach Wien",
    sourceUrl: "https://www.christ.at/product/89194037/christ-damenring-89194037/index.html",
    purchase: true,
    type: "gutschein",
  }],
  ['instagram-ai-b0aed63a60c8', {
    digest: "0f08f888510d139b8d260b0ba9690ba20e94961a441f8cefa38e0feda7d5b144",
    category: "events",
    rawType: "gratis",
    title: "Gratisprogramm in der Innenstadt und im Prater",
    purchase: false,
    description: "Am 31. Dezember 2026 beginnt das Gratisprogramm an sechs Plätzen der Innenstadt um 14 Uhr. Der Riesenradplatz folgt um 18 Uhr, der Rathausplatz um 22 Uhr. Ende gegen 2 Uhr am 1. Jänner. Kein Ticket nötig. Speisen und Getränke kosten extra, das Becherpfand beträgt 3 €.",
    location: "Wiener Innenstadt, 1010 Wien, und Riesenradplatz, 1020 Wien",
    sourceUrl: "https://wienersilvesterpfad.at/allgemeine-infos/",
    guide: "wiener-silvesterpfad-programm",
    type: "gratis",
    calendar: {"label":"31. Dezember · ab 14 Uhr","title":"Ohne Ticket zum Wiener Silvesterpfad","note":"Innenstadt und Prater. Das Programm läuft bis etwa 2 Uhr früh. Essen und Getränke kosten extra.","days":["2026-12-31"]},
  }],
  ['community:21c5859c-3c61-40c7-9dce-20d7c6c64610', {
    digest: "d30e27c7191cd4569a02c640601708f01d694f0644444a9851f15f456747a26b",
    category: "essen",
    rawType: "gutschein",
    title: "Kleiner Kaffee um 1 € zur ersten Newsletter-Anmeldung",
    description: "Bestätige die erste Anmeldung zum Ströck-Newsletter per E-Mail. Den persönlichen Gutschein aus der Willkommensmail an der Kassa am Handy zeigen. Ein kleines Kaffeegetränk wie Melange, Verlängerter oder Espresso Macchiato kostet damit 1 €. Frist und Filialteilnahme vorab prüfen.",
    location: "Wien · teilnehmende Ströck-Filialen mit Kaffeeausschank",
    guide: "stroeck-newsletter-kaffee-1-euro-wien",
    reviewThrough: "2027-01-29",
  }],
  ['meta-ig-18101671448672416', {
    digest: "42b3bcdebaa1a9d766e1a57b67026f12ec1132f381e8176638a329ed97794617",
    category: "essen",
    rawType: "rabatt",
    title: "50 % auf Kindergerichte bis 12 Jahre von Montag bis Freitag",
    description: "Für Kinder bis zwölf Jahre kosten Kindergerichte von Montag bis Freitag zwischen 15.30 und 17.30 Uhr die Hälfte. An Silvester schließt das Gasthaus schon um 16 Uhr. Frag vorher, ob der Rabatt an Feiertagen gilt.",
    location: "Kagraner Platz 33, 1220 Wien",
    sourceUrl: "https://www.napoleon.wien/2026/11/05/napoleon-kinder-happy-hour-50-auf-kindergerichte/",
    guide: "napoleon-kinder-happy-hour-wien",
    reviewThrough: "2027-01-29",
  }],
  ['power-food-18b3d86d8172', {
    digest: "0ea0fbe6b63559dfe7531464bc05f882bc862b22bf0af0e446abaa06a8b8d237",
    category: "essen",
    rawType: "freebie",
    title: "Drei Baguettes kaufen, das vierte gratis",
    description: "Bei der Bäckerei Schwarz bekommst du beim Kauf von drei Baguettes ein viertes gratis. Zur Auswahl gehören Chili, Nuss, Tomate, Olive, Zwiebel, Kürbis und Classic. Frag in der Filiale nach den verfügbaren Sorten.",
    location: "Wien · Verkaufsfilialen der Bäckerei Schwarz",
    guide: "baeckerei-schwarz-baguette-3plus1-wien",
    type: "zugabe",
    paid: 3,
    purchase: true,
    reviewThrough: "2027-01-29",
  }],
  ['benefit-drei-plus-1c1f9cab861670a1', {
    digest: "cf02bcae4029671ec3f9a66452bf5eae851299af71e7c28f2a4f842610259b75",
    category: "fitness",
    rawType: "rabatt",
    title: "Mit Drei 10 % auf neue clever fit Mitgliedschaften",
    description: "Als neues Mitglied sparst du mit Drei 10 % auf jede Mitgliedschaft. Auf Zusatzleistungen erhalten alle Mitglieder 25 % Rabatt. Sende CLEVER gratis per SMS an 5353. Löse den Code im teilnehmenden Studio der MCDC Fitness Holding Group ein, als Neumitglied auch auf clever-fit.com. Prüfe vor Abschluss die Studioliste und Vertragsbedingungen.",
    location: "Teilnehmende clever fit Studios in Wien",
    guide: "clever-fit-wien-drei-rabatt",
    member: true,
    reviewThrough: "2027-01-29",
  }],
  ['g2-mpwntm', {
    digest: "f3fcd9ae7a72c793a9fbef9e6289ac6c56ad43829466be0e74a2e8579e00e51d",
    category: "essen",
    rawType: "rabatt",
    title: "30 % auf ausgewählte „Super Deals“ bei Marden",
    description: "Wähle bei Lieferando deine Adresse und die Bestellzeit. Sind Gerichte als „Super Deals“ mit 30 % gekennzeichnet, kontrolliere den Abzug im Warenkorb. Liefer- und Servicekosten können dazukommen.",
    location: "Rosaliagasse 1, 1120 Wien",
    reviewThrough: "2027-01-02",
  }],
  ['power-food-59969e313103', {
    digest: "ccc523546cf19f604012b90830aca76e0d7f5db75e548fa80d8ec1f629d6d7f7",
    category: "kaffee",
    rawType: "rabatt",
    title: "Jeder Kaffee um 2,50 € von 8 bis 9 Uhr",
    description: "Montag bis Freitag kostet im Café Hummel zwischen 8 und 9 Uhr jeder Kaffee 2,50 €. Für Feiertage prüfe vor dem Besuch die Öffnungszeiten und ob der Frühpreis gilt.",
    location: "Josefstädter Straße 66, 1080 Wien",
    guide: "cafe-hummel-kaffee-250-wien",
    reviewThrough: "2027-01-29",
  }],
  ['benefit-magenta-moments-oz9vs', {
    digest: "4d5c003a29219d419256b9f4542f34ca7b260c534273b52ca36bab550e28828b",
    category: "kultur",
    rawType: "bogo",
    title: "Dienstags 1+1 Kinotickets mit Magenta Moments",
    description: "Als Magenta-Kunde ab 18 mit aktivierten Magenta Moments bekommst du zu einem Vollpreisticket ein zweites gratis. Zeige den QR-Code aus der Mein Magenta App vor dem Bezahlen an der Kinokassa. Sondervorstellungen sind ausgenommen. Nicht kombinierbar. Bis auf Widerruf, Details in der App.",
    location: "Hollywood Megaplex Wien Gasometer und Wien SCN",
    sourceUrl: "https://www.megaplex.at/inhalt/magenta-moments",
    guide: "magenta-moments-kino-1plus1-wien",
    member: true,
    app: true,
    reviewThrough: "2027-01-29",
  }],
  ['g2-31pd49', {
    digest: "22af10fc395b0f05c037529dc9f0df520d6c3b7a1e07f15854328b0e3501fb03",
    category: "essen",
    rawType: "freebie",
    title: "Gratis Pizza Margherita ab 20 € Bestellwert",
    description: "Bei Wiener Laziz Food bekommst du ab 20 € Bestellwert eine Pizza Margherita gratis dazu. Ruf unter 01 923 00 09 an und frag bei der Bestellung nach der Aktion. Täglich von 11 bis 22 Uhr geöffnet. Liefergebiet, Gebühren und Teilnahme bei Bestellung über andere Plattformen bitte vorab klären.",
    location: "Ratschkygasse 22, 1120 Wien",
    guide: "gratis-pizza-wien-laziz-food",
    reviewThrough: "2027-01-29",
  }],
  ['benefit-drei-plus-1m300u0', {
    digest: "b9b7b30b9aa7cf4519586ffcbdea81bb82a9e8451258caf6415b1feeb4407e52",
    category: "essen",
    rawType: "gratis",
    title: "Mit Drei donnerstags 2+1 Pizza",
    description: "Bei Pizza Mann ist die günstigste oder eine gleich teure Pizza gratis. Sende PIZZA gratis per SMS an 5353 und gib den Code gleich bei der Bestellung an. Gilt vor Ort und bei Abholung. Lieferung nur telefonisch oder eingeloggt auf pizzamann.at, ausgenommen 1210, 1220 und 6020. Zustellung 3,90 €, kein Mindestbestellwert. Nicht per App, an Feiertagen oder für Family Pizza und Pizza der Woche. Ein Code pro Bestellung, nicht kombinierbar. Bis auf Widerruf.",
    location: "Pizza Mann Wien · Liefergebiet beachten",
    guide: "pizzamann-drei-plus-wien",
    member: true,
    app: false,
    type: "zugabe",
    paid: 2,
    purchase: true,
    reviewThrough: "2027-01-29",
  }],
  ['benefit-drei-plus-1g2bha9', {
    digest: "45bd0d96fe081921ee6b61d3acaccad936bc1a546aef3a511c7de99661aab7d9",
    category: "kultur",
    rawType: "bogo",
    title: "Drei KinoDonnerstag mit Zuschlag für die zweite Karte",
    description: "Mit Drei-Handyvertrag zahlst du donnerstags den regulären Preis für Ticket eins und einen Zuschlag für Ticket zwei. Weitere Aufschläge für Überlänge, bestimmte Formate und Sitzplätze möglich. Sende KINO gratis per SMS an 2121 und zahle mit dem Code an der Kinokassa. Ab Mittwoch online nur reservieren. Ein persönlicher Code pro Donnerstag. Ausgenommen up-Abo, Wertkarte, Internettarife, Sondervorstellungen, Suiten und MX4D. Bis auf Widerruf.",
    location: "9 teilnehmende Cineplexx- und Constantin-Film-Kinos in Wien",
    guide: "kinodonnerstag-wien-drei",
    member: true,
    paid: 0,
    brand: "Cineplexx und Constantin Film",
    type: "rabatt",
    purchase: true,
    reviewThrough: "2027-01-29",
  }],
  ['benefit-drei-plus-aekytk', {
    digest: "cc2a00cbaff051a92c257d73daaa16c0d78acaccb45a284910862f35b48b68e8",
    category: "essen",
    rawType: "bogo",
    title: "Zwei Thunfisch-Wraps zum Preis von einem mit Drei Plus",
    description: "Bis einschließlich 3. Jänner 2027 erhältst du bei NORDSEE mit dem Drei-Plus-Gutschein zwei Thunfisch-Wraps zum Preis von einem. Öffne beim Anbieter „Zum Gutschein“ und zeige den QR-Code beim Kauf. Einmal pro Person und Einkauf, ausgenommen Autobahnraststätten. Danach wechselt die Sorte.",
    location: "Teilnehmende NORDSEE-Filialen in Wien",
    guide: "nordsee-wrap-1plus1-wien",
    member: true,
    type: "bogo",
  }],
  ['benefit-drei-plus-1ivo36q', {
    digest: "57179e6141aa35d6261fbd2b03f404c9836a24c7d8bdda0174d77305647ecce5",
    category: "kultur",
    rawType: "rabatt",
    title: "Mit Drei mittwochs 50 % auf den zweiten Thermeneintritt",
    description: "Mittwochs ab 18 Uhr zahlt deine Begleitperson, auch ein Kind, den halben Thermeneintritt. Feiertage ausgenommen. Kaufe und nutze beide Karten am selben Tag. Zeige an der Kassa den ausgedruckten Gutschein oder die Antwort auf die Gratis-SMS THERME an 5353. Ein Gutschein pro Person. Gilt nicht für Gutscheinkäufe, Sauna, Gastronomie, Massage oder andere Extras. Nicht kombinierbar, keine Barablöse. Bis auf Widerruf.",
    location: "Therme Wien, Kurbadstraße 14, 1100 Wien",
    guide: "therme-wien-drei-plus-mittwoch",
    member: true,
    purchase: true,
    reviewThrough: "2027-01-29",
  }],
  ['benefit-drei-plus-1fwwa4y', {
    digest: "e5ab4535575470b468d3e35703e7478d63a9043410cb90f761efd3bf1a7cb9b8",
    category: "kultur",
    rawType: "bogo",
    title: "Mit Drei 1+1 Eintritt bei Madame Tussauds Wien",
    description: "Zu einem Standardticket zum Vollpreis bekommst du täglich ein zweites gratis. Sende WACHSFIGUR gratis per SMS an 5353 und zeige die Bestätigung an der Kassa. Ein Gutschein pro Person und Tag. Paar-, Familien-, Kombi- und Eventtickets sind ausgenommen. Nicht kombinierbar, keine Barablöse. Kopieren und Weiterverkauf verboten. Bis auf Widerruf.",
    location: "Madame Tussauds, Riesenradplatz 5–6, 1020 Wien",
    guide: "madame-tussauds-wien-drei-plus-1plus1",
    member: true,
    reviewThrough: "2027-01-29",
  }],
  ['b1-s5vhj5', {
    digest: "d46b98d325a04aee307441122f06275f80436b6f3ef707fe00c831ab815b137f",
    category: "kaffee",
    rawType: "gratis",
    title: "Gratis Heißgetränk mit IKEA Family bei IKEA Wien Nord",
    description: "Zeige deine kostenlose IKEA Family Karte an der Restaurantkassa. Pro Besuch bekommst du einen Kaffee, Tee oder eine heiße Schokolade gratis. IKEA Wien Westbahnhof ist ausgenommen. Verfügbarkeit kann je nach Datum, Saison und Region variieren.",
    location: "IKEA Wien Nord, Sverigestraße 1A, 1220 Wien",
    guide: "gratis-heissgetraenk-ikea-wien",
    member: true,
    reviewThrough: "2027-01-29",
  }],
  ['top-6', {
    digest: "c6b7957372c902a17250dd5d422ddf67702676b57a23bd7126e51cdf988ff6ea",
    category: "essen",
    rawType: "gratis",
    title: "Kostenlos Lebensmittel am Fairteiler mitnehmen",
    description: "An öffentlichen Fairteilern in Wien darf jede Person übrig gebliebene Lebensmittel gratis mitnehmen, wenn etwas da ist. Keine Anmeldung nötig. Prüfe vor dem Besuch die Zugangszeiten, Hausregeln und mögliche Ferienpausen des jeweiligen Standorts.",
    location: "Öffentliche Fairteiler in Wien",
    sourceUrl: "https://wiki.foodsharing.network/wiki/Fairteiler_und_Abgabestellen",
    guide: "foodsharing-wien-gratis-lebensmittel",
    reviewThrough: "2027-01-29",
  }],
  ['joe-omv-xlrh16', {
    digest: "e817c57eab04434495003cb98942f8498c8c421426745fb55c036bc9185b6d17",
    category: "supermarkt",
    rawType: "rabatt",
    title: "30 % auf OMV TopWash Top oder Sensation für 150 Ös",
    description: "Löse 150 Ös aus dem jö Bonus Club ein und spare 30 % auf das Waschprogramm Top oder Sensation. Zeige die jö-Karte oder App gleich zu Beginn an der Kassa. Keine Zahlung mit Tankkarten wie ROUTEX. Nicht mit Gutscheinen oder Aktionen kombinierbar. Prüfe vorab, ob die Station teilnimmt und das Programm anbietet.",
    location: "Teilnehmende OMV-Stationen mit TopWash in Wien",
    sourceUrl: "https://www.omv.at/de/markenpartner/joe-partner",
    guide: "omv-topwash-30-prozent-joe",
    member: true,
    reviewThrough: "2027-01-29",
  }],
]);

// These cards depend on verified individual days or a finite editorial
// review. Do not lose that restriction by falling back to a generic range.
export function needsViennaListing(id) {
  const row = viennaListings.get(id);
  return Boolean(row?.calendar || row?.reviewThrough);
}

export function reviewedViennaListing(deal, today) {
  const match = viennaListings.get(deal.id);
  if (!match || match.rawType !== deal.type
      || deal.hidden || deal.validity?.status === 'blocked' || deal.pipelineLifecycle?.manualDecision === 'rejected'
      || (match.reviewThrough && today > match.reviewThrough)) return null;
  const digest = fingerprintOf(deal);
  if (match.category === deal.category && match.digest === digest) return match;
  // Keep the reviewed category and fingerprint paired across feed normalizations.
  const previous = match.previousSnapshot;
  return previous && previous.category === deal.category && previous.digest === digest
    ? { ...match, ...previous } : null;
}

for (const [id, row] of viennaListings) {
  if (row.guide) reviewed.set(id, [row.guide, row.digest]);
}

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
