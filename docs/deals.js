(() => {
  const form = document.querySelector('.deal-filters');
  const grid = document.getElementById('dealGrid');
  if (!form || !grid) return;
  const cards = [...grid.querySelectorAll('.live-deal-card')];
  const search = document.getElementById('dealSearch');
  const district = document.getElementById('dealDistrict');
  const sort = document.getElementById('dealSort');
  const app = document.getElementById('dealApp');
  const member = document.getElementById('dealMember');
  const purchase = document.getElementById('dealPurchase');
  const todayOnly = document.getElementById('dealToday');
  const linkStatus = document.getElementById('dealLinkStatus');
  const count = document.getElementById('dealCount');
  const empty = document.getElementById('dealEmpty');
  const reset = form.querySelector('[type="reset"]');
  const buttons = [...form.querySelectorAll('[data-deal-type]')];
  const weekend = document.querySelector('[data-weekend-end]');
  const calendar = document.getElementById('termine');
  const calendarLink = document.getElementById('terminLink');
  const viennaDay = new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const normalize = value => value.toLocaleLowerCase('de-AT').replace(/ß/g, 'ss')
    .replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const districtLabels = new Map([...district.querySelectorAll('option')]
    .filter(option => option.value !== 'all').map(option => [option.value, option.textContent]));
  const searchable = new Map(cards.map(card => {
    const districts = card.dataset.districts.split(' ');
    const labels = districts.map(code => districtLabels.get(code) || code).join(' ');
    return [card, normalize(`${card.textContent} ${labels}`)];
  }));
  const expiryOrder = card => card.dataset.expiry === undefined ? Infinity : Number(card.dataset.expiry);
  let type = 'all', renderedSort = 'recommended', timer;
  // A single timer for the next exact end or Vienna day rollover. Binary
  // search avoids assuming a fixed UTC offset on daylight-saving weekends.
  function nextDay(now) {
    const current = viennaDay.format(now);
    let low = now, high = now + 26 * 3600000;
    while (high - low > 1) {
      const mid = Math.floor((high + low) / 2);
      if (viennaDay.format(mid) === current) low = mid;
      else high = mid;
    }
    return high;
  }
  let midnight = 0;

  function searchIntent(input) {
    const amounts = new Set();
    let value = normalize(input.trim()).replace(/(?<![\p{L}\d+])(?:bogo|(?:2|zwei)[\s-]*(?:fur|for)[\s-]*(?:1|eins)|(\d+)\s*\+\s*(\d+))(?![\p{L}\d+]|[.,]\d|\s*(?:€|eur(?:o)?\b))/gu,
      (_, paid, free) => {
        amounts.add(!paid ? 1 : /^[1-9]$/.test(paid) && free === '1' ? Number(paid) : -1);
        return ' ';
      });
    const paid = amounts.size > 1 ? -1 : amounts.values().next().value;
    const free = /\b(?:gratis|kostenlos|ohne einkauf)\b/u.test(value);
    if (free) value = value.replace(/\b(?:gratis|kostenlos|ohne einkauf)\b/gu,' ');
    return { terms: value.split(/\s+/).filter(Boolean), paid, free: free && !paid };
  }

  // The state belongs only to this navigation entry. Nothing is sent to a
  // server or added to the shared URL. A fresh deep link opens unfiltered.
  function remember() {
    try {
      const current = window.history?.state || {};
      window.history?.replaceState({ ...current, ffFilters: { search: search.value, type,
        district: district.value, sort: sort.value, app: !!app?.checked,
        member: !!member?.checked, purchase: !!purchase?.checked, today: !!todayOnly?.checked } }, '');
    } catch { /* Safari may rate-limit replaceState while typing. */ }
  }
  function restore() {
    const saved = window.history?.state?.ffFilters;
    if (saved && typeof saved.search === 'string') {
      search.value = saved.search;
      district.value = districtLabels.has(saved.district) ? saved.district : 'all';
      sort.value = ['recommended','ending','brand'].includes(saved.sort) ? saved.sort : 'recommended';
      if (app) app.checked = saved.app === true;
      if (member) member.checked = saved.member === true;
      if (purchase) purchase.checked = saved.purchase === true;
      if (todayOnly) todayOnly.checked = saved.today === true;
      type = buttons.some(b => b.dataset.dealType === saved.type) ? saved.type : 'all';
    }
    update();
  }
  function changed() { remember(); update(); }
  function update() {
    const { terms, paid, free } = searchIntent(search.value);
    const now = Date.now();
    const parts = Object.fromEntries(viennaDay.formatToParts(now).map(({ type, value }) => [type, value]));
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const weekday = String(new Date(today+'T12:00Z').getUTCDay());
    const available = { all: 0 };
    if (now >= midnight) midnight = nextDay(now);
    let next = midnight, visible = 0;
    if (weekend?.dataset?.weekendEnd) {
      const end = Date.parse(weekend.dataset.weekendEnd);
      weekend.hidden = !(end >= now);
      if (!weekend.hidden) next = Math.min(next, end + 1);
    }
    if (calendar) {
      let upcoming = 0;
      for (const link of calendar.querySelectorAll('[data-calendar-end]')) {
        const end = Number(link.dataset.calendarEnd);
        link.hidden = !(end > now);
        if (!link.hidden) { upcoming++; next = Math.min(next, end); }
      }
      calendar.hidden = !upcoming;
      if (calendarLink) calendarLink.hidden = !upcoming;
    }
    const requested = window.location?.hash?.slice(1) || '';
    const linked = /^deal-[a-z0-9-]{1,72}$/.test(requested) && document.getElementById(requested);
    if (linkStatus) linkStatus.hidden = !requested.startsWith('deal-');
    for (const card of cards) {
      // Only server-admitted, published cards receive this explicit marker.
      // A real date always wins; the review schedule is never an offer expiry.
      const unexpired = card.dataset.expiryDay ? card.dataset.expiryDay >= today
        : card.dataset.expiry !== undefined ? Number(card.dataset.expiry) > now
          : card.dataset.expiryUnknown === 'true'
            && (!card.dataset.reviewThrough || card.dataset.reviewThrough >= today);
      // Separate event dates can have gaps, even on the same weekday.
      const { validDays } = card.dataset;
      const active = unexpired && (validDays === undefined || validDays.split(/\s+/).includes(today));
      if (active && !card.dataset.expiryDay) next = Math.min(next, expiryOrder(card));
      if (active && linked && (card === linked || card.contains?.(linked)) && linkStatus) linkStatus.hidden = true;
      const inScope = active && (!paid || Number(card.dataset.paid) === paid)
        && (!free || card.dataset.type === 'gratis')
        && (!app?.checked || card.dataset.app === 'true')
        && (!member?.checked || card.dataset.member === 'true')
        && (!purchase?.checked || card.dataset.purchase === 'true')
        && (!todayOnly?.checked || validDays !== undefined || card.dataset.days?.includes(weekday))
        && (district.value === 'all' || card.dataset.districts.split(' ').includes(district.value))
        && terms.every(term => searchable.get(card).includes(term));
      if (inScope) {
        available.all++;
        available[card.dataset.type] = (available[card.dataset.type] || 0) + 1;
      }
      const matches = inScope && (type === 'all' || card.dataset.type === type);
      card.hidden = !matches;
      if (matches) visible++;
    }
    if (window.setTimeout) {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, Math.max(1, next - Date.now()));
    }
    if (sort.value !== renderedSort) {
      renderedSort = sort.value;
      const ordered = [...cards].sort((a, b) => {
        if (sort.value === 'ending') return expiryOrder(a) - expiryOrder(b) || Number(a.dataset.order) - Number(b.dataset.order);
        if (sort.value === 'brand') return a.querySelector('.live-deal-brand').textContent.localeCompare(b.querySelector('.live-deal-brand').textContent, 'de-AT') || Number(a.dataset.order) - Number(b.dataset.order);
        return Number(a.dataset.order) - Number(b.dataset.order);
      });
      for (const card of ordered) grid.appendChild(card);
    }
    count.textContent = `${visible} ${visible === 1 ? 'Deal' : 'Deals'}`;
    empty.hidden = visible !== 0 || cards.length === 0;
    reset.hidden = !member?.checked && !purchase?.checked && !app?.checked && !todayOnly?.checked && !search.value && district.value === 'all' && type === 'all' && sort.value === 'recommended';
    for (const button of buttons) {
      const buttonType = button.dataset.dealType;
      button.querySelector('span').textContent = available[buttonType] || 0;
      button.disabled = buttonType !== 'all' && !available[buttonType];
      button.setAttribute('aria-pressed', String(buttonType === type));
    }
  }

  form.addEventListener('submit', event => event.preventDefault());
  search.addEventListener('input', changed);
  app?.addEventListener('change', changed);
  member?.addEventListener('change', changed);
  purchase?.addEventListener('change', changed);
  todayOnly?.addEventListener('change', changed);
  district.addEventListener('change', changed);
  sort.addEventListener('change', changed);
  for (const button of buttons) button.addEventListener('click', () => { type = type === button.dataset.dealType ? 'all' : button.dataset.dealType; changed(); });
  form.addEventListener('reset', event => {
    event.preventDefault();
    search.value = '';
    district.value = 'all';
    sort.value = 'recommended';
    type = 'all';
    if (app) app.checked = false;
    if (member) member.checked = false;
    if (purchase) purchase.checked = false;
    if (todayOnly) todayOnly.checked = false;
    changed();
  });
  document.querySelector('[data-reset-filters]').addEventListener('click', () => {
    form.reset();
    search.focus();
  });
  window.addEventListener('pageshow', () => {
    restore();
    // WebKit can reset a search input with autocomplete=off *after*
    // pageshow, leaving the correct result list next to an empty field.
    window.setTimeout(restore, 0);
  });
  window.addEventListener('hashchange', update);
  window.addEventListener('pagehide', remember);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update(); });
  form.hidden = false;
  restore();
})();
