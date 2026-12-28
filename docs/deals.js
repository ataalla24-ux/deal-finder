(() => {
  const form = document.querySelector('.deal-filters');
  const grid = document.getElementById('dealGrid');
  if (!form || !grid) return;
  const cards = [...grid.querySelectorAll('.live-deal-card')];
  const search = document.getElementById('dealSearch');
  const district = document.getElementById('dealDistrict');
  const sort = document.getElementById('dealSort');
  const count = document.getElementById('dealCount');
  const empty = document.getElementById('dealEmpty');
  const reset = form.querySelector('[type="reset"]');
  const buttons = [...form.querySelectorAll('[data-deal-type]')];
  const weekend = document.querySelector('[data-weekend-end]');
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

  function update() {
    const terms = normalize(search.value.trim()).split(/\s+/).filter(Boolean);
    const now = Date.now();
    const parts = Object.fromEntries(viennaDay.formatToParts(now).map(({ type, value }) => [type, value]));
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const available = { all: 0 };
    if (now >= midnight) midnight = nextDay(now);
    let next = midnight, visible = 0;
    if (weekend?.dataset?.weekendEnd) {
      const end = Date.parse(weekend.dataset.weekendEnd);
      weekend.hidden = !(end >= now);
      if (!weekend.hidden) next = Math.min(next, end + 1);
    }
    for (const card of cards) {
      // Only server-admitted, published cards receive this explicit marker.
      // A real date always wins; the review schedule is never an offer expiry.
      const active = card.dataset.expiryDay ? card.dataset.expiryDay >= today
        : card.dataset.expiry !== undefined ? Number(card.dataset.expiry) > now
          : card.dataset.expiryUnknown === 'true';
      if (active && !card.dataset.expiryDay) next = Math.min(next, expiryOrder(card));
      const inScope = active && (district.value === 'all' || card.dataset.districts.split(' ').includes(district.value))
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
    reset.hidden = !search.value && district.value === 'all' && type === 'all' && sort.value === 'recommended';
    for (const button of buttons) {
      const buttonType = button.dataset.dealType;
      button.querySelector('span').textContent = available[buttonType] || 0;
      button.disabled = buttonType !== 'all' && !available[buttonType];
      button.setAttribute('aria-pressed', String(buttonType === type));
    }
  }

  form.addEventListener('submit', event => event.preventDefault());
  search.addEventListener('input', update);
  district.addEventListener('change', update);
  sort.addEventListener('change', update);
  for (const button of buttons) button.addEventListener('click', () => { type = button.dataset.dealType; update(); });
  form.addEventListener('reset', event => {
    event.preventDefault();
    search.value = '';
    district.value = 'all';
    sort.value = 'recommended';
    type = 'all';
    update();
  });
  document.querySelector('[data-reset-filters]').addEventListener('click', () => {
    form.reset();
    search.focus();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) update(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update(); });
  form.hidden = false;
  update();
})();
