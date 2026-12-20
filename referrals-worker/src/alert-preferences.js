// Device settings are untrusted. Never copy arbitrary location labels or other
// client fields to storage. Only the rounded centres offered by the apps work.
// Source: Wiener Linien OGD, CC BY 4.0, 58 selected stops rounded to 0.001°.
// https://www.data.gv.at/katalog/dataset/cfba4373-a654-3e0b-80f8-348738169f95
const centres = new Set([
  '48217/16342', // Alser Straße
  '48238/16424', // Alte Donau
  '48151/16317', // Alterlaa
  '48161/16325', // Am Schöpfwerk
  '48223/16475', // Aspernstraße
  '48249/16366', // Bhf. Heiligenstadt
  '48197/16261', // Bhf. Hütteldorf
  '48174/16332', // Bhf. Meidling
  '48229/16411', // Donauinsel
  '48237/16380', // Dresdner Straße
  '48218/16331', // Elterleinplatz
  '48192/16414', // Erdberg
  '48257/16400', // Floridsdorf
  '48231/16329', // Gersthof
  '48242/16385', // Handelskai
  '48185/16376', // Hauptbahnhof
  '48188/16304', // Hietzing
  '48199/16312', // Hütteldorfer Straße
  '48211/16339', // Josefstädter Straße
  '48243/16434', // Kagran
  '48250/16443', // Kagraner Platz
  '48197/16401', // Kardinal-Nagl-Platz
  '48201/16369', // Karlsplatz
  '48214/16414', // Krieau
  '48135/16284', // Liesing
  '48191/16358', // Margaretenplatz
  '48184/16329', // Meidling Hauptstraße
  '48218/16406', // Messe-Prater
  '48206/16385', // Mitte-Landstraße
  '48203/16361', // Museumsquartier
  '48198/16350', // Neubaugasse
  '48231/16353', // Nußdorfer Straße
  '48142/16400', // Oberlaa
  '48212/16312', // Ottakring
  '48193/16354', // Pilgramgasse
  '48219/16392', // Praterstern
  '48210/16355', // Rathaus
  '48195/16386', // Rennweg
  '48174/16378', // Reumannplatz
  '48203/16391', // Rochusgasse
  '48194/16407', // Schlachthausgasse
  '48217/16371', // Schottenring
  '48214/16362', // Schottentor
  '48212/16378', // Schwedenplatz
  '48186/16319', // Schönbrunn
  '48226/16508', // Seestadt
  '48170/16420', // Simmering
  '48222/16353', // Spitalgasse
  '48236/16358', // Spittelau
  '48219/16448', // Stadlau
  '48208/16372', // Stephansplatz
  '48219/16381', // Taborstraße
  '48254/16431', // Veterinärmedizinische Universität
  '48205/16358', // Volkstheater
  '48197/16338', // Westbahnhof
  '48168/16345', // Wienerberg City
  '48225/16349', // Währinger Straße-Volksoper
  '48197/16345', // Zieglergasse
]);
const categories = ['food', 'events', 'shopping', 'travel'];
function centre(point) {
  const { lat, lon } = point || {};
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const x = Math.round(lat * 1000), y = Math.round(lon * 1000);
  return x / 1000 === lat && y / 1000 === lon && centres.has(x + '/' + y) ? { lat, lon } : null;
}

function profile(p, now) {
  if (!p || p.version !== 1 || typeof p.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.id) ||
      !Array.isArray(p.categories) || !p.categories.length || p.categories.length > categories.length ||
      p.categories.some(c => !categories.includes(c)) || new Set(p.categories).size !== p.categories.length ||
      typeof p.freeOnly !== 'boolean' || typeof p.extra !== 'boolean' ||
      ![500, 2000, 5000].includes(p.radiusMeters) || !Array.isArray(p.places) || p.places.length > 3 ||
      !Number.isInteger(p.startHour) || p.startHour < 9 || p.startHour > 17 ||
      !Number.isInteger(p.endHour) || p.endHour > 21 || p.endHour <= p.startHour ||
      !Number.isFinite(p.consentAt) || p.consentAt <= 0 || p.consentAt > now + 300000) return null;
  const places = p.places.map(centre);
  if (places.includes(null) || new Set(places.map(c => c.lat + '/' + c.lon)).size !== places.length) return null;
  return { version: 1, id: p.id, categories: [...p.categories], places, radiusMeters: p.radiusMeters,
    startHour: p.startHour, endHour: p.endHour, consentAt: p.consentAt, freeOnly: p.freeOnly, extra: p.extra };
}

// A malformed replacement must not leave the previous (potentially more
// permissive) profile sending. Persist a disabled registration instead.
export function withAlertPreferences(device, body, now) {
  if (device.policyVersion !== 5 || !device.enabled || !device.marketingEnabled || device.consentVersion !== 3) return device;
  const pro = ['pro', 'plus'].includes(device.plan);
  const district = body.highlightDistrict;
  const preferences = body.adaptiveTiming === true ? { adaptiveTiming: true } : {};
  if (body.personalAlerts != null && pro) {
    const personalAlerts = profile(body.personalAlerts, now);
    if (!personalAlerts) return { ...device, enabled: false, dailyEnabled: false, marketingEnabled: false,
      consentVersion: 0, consentAt: null };
    preferences.personalAlerts = personalAlerts;
  } else if (Number.isInteger(district) && district >= 1 && district <= 23) {
    preferences.highlightDistrict = district;
  }
  // The client supplies a store purchase time solely for the next regular
  // selection. It cannot grant an entitlement, consent or an extra slot.
  const start = body.trialStartedAt;
  if (pro && device.environment === 'production' && Number.isSafeInteger(start) &&
      start > 0 && start <= device.revision && start <= now && now < start + 86400000) {
    preferences.trialUntil = start + 86400000;
  }
  return { ...device, ...preferences };
}

export function acceptsPersonal(device, hour, now) {
  const p = device.personalAlerts;
  return device.policyVersion === 5 && device.enabled && device.marketingEnabled && device.consentVersion === 3 &&
    device.consentAt > 0 && device.consentAt <= now + 300000 && ['pro', 'plus'].includes(device.plan) &&
    Boolean(p && p.consentAt > 0 && p.consentAt <= now + 300000 && p.startHour <= hour && hour < p.endHour);
}
