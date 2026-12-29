(() => {
  const form = document.getElementById('offer-form');
  const fields = document.getElementById('fields');
  const status = document.getElementById('status');
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Vienna' }).format(new Date());
  form.elements.expires.min = today();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (fields.disabled) return;
    const value = key => form.elements[key].value.trim();
    const required = ['brand','type','title','distance','description','url'];
    const missing = required.find(key => !value(key));
    if (missing) {
      status.textContent = 'Bitte fülle alle Pflichtfelder aus.';
      form.elements[missing].focus();
      return;
    }
    const offer = Object.fromEntries([...required,'expires'].map(key => [key,value(key)]));
    if (offer.expires && offer.expires < today()) {
      status.textContent = 'Bitte prüfe das Datum. Der angegebene Tag ist bereits vorbei.';
      form.elements.expires.focus();
      return;
    }
    try {
      const link = new URL(offer.url);
      if (link.protocol !== 'https:' || link.username || link.password) throw Error();
    } catch {
      status.textContent = 'Bitte verwende einen öffentlichen HTTPS-Link ohne Zugangsdaten.';
      form.elements.url.focus();
      return;
    }
    if (value('repeat')) offer.description += '\nWiederkehrende Aktion · '+value('repeat');
    offer.submittedFrom = 'merchant-editorial-web';
    offer.language = 'de';
    fields.disabled = true;
    status.textContent = 'Wir übermitteln deine Meldung …';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const common = { credentials:'omit', cache:'no-store', redirect:'error', signal:controller.signal };
      const response = await fetch('push-config.json',common);
      if (!response.ok) throw Error();
      const config = await response.json();
      const target = new URL('/api/deals/submissions', config.referralApiBase);
      if (!config.referralEnabled || target.protocol !== 'https:' || target.username || target.password) throw Error();
      const result = await fetch(target.href,{
        ...common, method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(offer),
      });
      if (result.status === 429) {
        status.textContent = 'Zu viele Meldungen in kurzer Zeit. Bitte versuche es später erneut.';
        return;
      }
      const receipt = await result.json();
      if (!result.ok || !receipt?.ok) throw Error();
      if (receipt.alreadyQueued) {
        status.textContent = 'Zu diesem Link liegt bereits eine Meldung vor. Falls dies ein anderer Deal ist, prüfe Titel, Filiale und Datum.';
        return;
      }
      if (!receipt.submission?.id) throw Error();
      form.reset();
      status.textContent = 'Danke! Deine Meldung ist zur Prüfung eingegangen. Es wurde keine Anzeige gebucht.';
    } catch {
      status.textContent = 'Der Eingang konnte nicht bestätigt werden. Deine Angaben bleiben hier im Formular. Bitte versuche es später erneut.';
    } finally {
      clearTimeout(timer);
      fields.disabled = false;
    }
  });
  fields.disabled = false;
})();
