(() => {
  const plan = document.getElementById('pfad-plan');
  if (!plan) return;
  const controls = plan.querySelector('.finder-controls');
  const select = controls.querySelector('select');
  const status = controls.querySelector('[role="status"]');
  const rows = plan.querySelectorAll('tbody tr');

  // Keep the entire evening on one timeline, from 14:00 to 26:00.
  const clock = hour => String(hour % 24).padStart(2, '0') + ':00';
  function minutes(time) {
    const [hour, minute] = time.split(':').map(Number);
    return (hour < 14 ? hour + 24 : hour) * 60 + minute;
  }
  for (let hour = 14; hour < 26; hour++) {
    select.add(new Option(clock(hour) + '–' + clock(hour + 1), String(hour)));
  }

  function filter() {
    const start = Number(select.value) * 60;
    let count = 0;
    for (const row of rows) {
      let active = false;
      for (const act of row.querySelectorAll('[data-start]')) {
        const from = minutes(act.dataset.start);
        const ended = act.dataset.end ? minutes(act.dataset.end) <= start : from < start;
        act.hidden = select.value !== '' && (ended || from >= start + 60);
        if (!act.hidden) active = true;
      }
      row.hidden = !active;
      if (active) count++;
    }
    status.textContent = count + (count === 1 ? ' Platz' : ' Plätze');
  }
  select.addEventListener('change', filter);
  filter();
  controls.hidden = false;
})();
