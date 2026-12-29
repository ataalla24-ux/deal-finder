(() => {
  const form = document.getElementById('offer-form');
  const fields = document.getElementById('fields');
  const status = document.getElementById('status');
  const option = document.getElementById('business-option');
  const preview = document.getElementById('business-preview');
  const message = document.getElementById('business-message');
  let confirmed = null;
  let cancelTransfer = null;

  function forgetOffer() {
    cancelTransfer?.();
    confirmed = null;
    if (option) option.hidden = true;
    if (message) message.textContent = '';
  }

  // Send only the public offer fields once, to the exact tab opened by this click.
  preview?.addEventListener('click', () => {
    if (!confirmed || cancelTransfer) return;
    message.textContent = '';
    const target = new URL('./?entwurf=1#business', window.location.href);
    const tab = window.open(target.href, '_blank');
    if (!tab) {
      message.textContent = 'Dein Browser hat den neuen Tab blockiert. Du kannst die Pakete auch ohne Datenübernahme ansehen.';
      return;
    }
    const deadline = Date.now() + 15000;
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener('message', ready);
      cancelTransfer = null;
      preview.disabled = false;
    };
    function ready(event) {
      if (event.origin !== target.origin || event.source !== tab || event.data !== 'ff-draft-ready-v1') return;
      stop();
      if (Date.now() >= deadline || !confirmed || tab.closed) return;
      try {
        if (tab.location.href !== target.href) return;
        tab.postMessage({ type:'ff-draft-v1', offer:confirmed }, target.origin);
        forgetOffer();
      } catch {
        message.textContent = 'Die Übernahme ist fehlgeschlagen. Du kannst die Anzeige auch manuell ausfüllen.';
      }
    }
    const timer = setTimeout(stop, 15000);
    cancelTransfer = stop;
    preview.disabled = true;
    window.addEventListener('message', ready);
  });
  if (option) {
    fields.addEventListener('input', forgetOffer);
    window.addEventListener('pagehide', forgetOffer);
  }

  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Vienna' }).format(new Date());
  form.elements.expires.min = today();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (fields.disabled) return;
    forgetOffer();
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
      if (!result.ok || receipt?.ok !== true) throw Error();
      if (receipt.alreadyQueued) {
        status.textContent = 'Zu diesem Link liegt bereits eine Meldung vor. Falls dies ein anderer Deal ist, prüfe Titel, Filiale und Datum.';
        return;
      }
      if (typeof receipt.submission?.id !== 'string' || !receipt.submission.id.trim()) throw Error();
      if (option) {
        const { brand, title, description, distance, expires, url } = offer;
        confirmed = { brand, title, description, distance, expires, url };
        option.hidden = false;
      }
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
