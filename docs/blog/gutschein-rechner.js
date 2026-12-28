(() => {
  const box = document.querySelector('[data-cart-comparison]');
  if (!box) return;
  const euro = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
  const price = cents => euro.format(cents / 100);
  const fields = [...box.querySelectorAll('input')];
  const result = box.querySelector('output');
  function cents(input) {
    const value = input.value.trim();
    if (!/^\d{1,5}([,.]\d{1,2})?$/.test(value)) return NaN;
    return Math.round(Number(value.replace(',', '.')) * 100);
  }
  function calculate() {
    const [basket, extra, delivery, newDelivery] = fields.map(cents);
    if (![basket, extra, delivery, newDelivery].every(Number.isFinite) || !basket) {
      result.textContent = 'Gib für den Warenwert einen positiven Betrag und für die übrigen Felder mindestens 0 ein. Zwei Nachkommastellen sind möglich.';
      return;
    }
    const original = basket + delivery;
    const value = basket + extra;
    if (value < 1500) {
      result.textContent = 'Zum Mindestwarenwert fehlen noch ' + price(1500 - value) + '. Gebühren zählen dafür nicht mit.';
      return;
    }
    const total = value + newDelivery - 1000;
    const difference = original - total;
    const message = difference > 0 ? 'Du sparst ' + price(difference) + '.'
      : difference < 0 ? 'Du zahlst ' + price(-difference) + ' mehr.' : 'Beide Bestellungen kosten gleich viel.';
    result.textContent = 'Ohne Gutschein ' + price(original) + ' · Mit Einladung und Extras ' + price(total) + '. ' + message
      + (basket >= 1500 && extra > 0 ? ' Schon der ursprüngliche Warenwert reicht für die Einladung.' : '');
  }
  box.addEventListener('input', calculate);
  calculate();
  box.hidden = false;
})();
