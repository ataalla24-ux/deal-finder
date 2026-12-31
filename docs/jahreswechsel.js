(() => {
  const link = document.querySelector('[data-jahreswechsel]');
  if (!link) return;
  const guide = '/blog/silvester-wien-gratis.html';
  // Vienna time. Change the wording at midnight, even in an open tab.
  const phases = [
    ['2026-12-31T18:00:00+01:00', '#silvesterpfad', 'Heute gratis · Silvester mit Kindern bis 18 Uhr'],
    ['2027-01-01T00:00:00+01:00', '#prater', 'Heute gratis · Silvester im Prater bis 2 Uhr'],
    ['2027-01-01T02:00:00+01:00', '#silvesterpfad', 'Silvesterpfad noch bis 2 Uhr · Eintritt frei'],
    ['2027-01-01T20:30:00+01:00', '#neujahr', 'Neujahr gratis · Programm am Riesenradplatz'],
  ];
  let timer;
  function refresh() {
    clearTimeout(timer);
    const now = Date.now();
    const phase = phases.find(([end]) => now < Date.parse(end));
    link.hidden = !phase || now < Date.parse('2026-12-31T00:00:00+01:00');
    if (link.hidden) return;
    const [end, section, label] = phase;
    link.href = guide + section;
    link.textContent = label;
    timer = setTimeout(refresh, Date.parse(end) - now);
  }
  refresh();
  window.addEventListener('pageshow', refresh);
  document.addEventListener('visibilitychange', refresh);
})();
