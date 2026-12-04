// Amount picker: a slider capped at the amount available, an exact-value box,
// and quick buttons (¼, ½, ¾, All). The box is the real form field; the slider follows it.

const FINE_UNITS = ['kg', 'L'];
const fmt = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

export function amountControl(root) {
  const range = root.querySelector('[data-range]');
  const input = root.querySelector('input[type=number]');
  const maxLabel = root.querySelector('[data-max-label]');
  const quick = root.querySelector('[data-quick]');
  let max = 0;
  let step = 1;

  const paint = () => {
    const v = Math.min(Math.max(parseFloat(range.value) || 0, 0), max || 1);
    range.style.setProperty('--fill', max > 0 ? `${(v / max) * 100}%` : '0%');
  };
  const setValue = (v, notify = true) => {
    input.value = v === '' || v === null || v === undefined ? '' : fmt(Math.round(v * 100) / 100);
    range.value = Number.isFinite(parseFloat(input.value)) ? Math.min(parseFloat(input.value), max) : 0;
    paint();
    if (notify) input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  range.addEventListener('input', () => setValue(parseFloat(range.value)));
  input.addEventListener('input', () => {
    const n = parseFloat(input.value);
    range.value = Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0;
    paint();
  });
  quick.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (b) { setValue(parseFloat(b.dataset.value)); input.focus(); }
  });

  return {
    /**
     * @param {object} o
     *   max       slider maximum (the amount available)
     *   unit      unit label shown in the box
     *   value     starting value ('' for empty)
     *   maxText   text on the right of the scale, e.g. "2.5 kg available"
     *   quick     [{ label, value }] buttons; default ¼ ½ ¾ All of max
     */
    set({ max: m = 0, unit = '', value = '', maxText = null, quick: buttons = null }) {
      max = Math.max(0, Math.round(m * 100) / 100);
      const fine = FINE_UNITS.includes(unit) || !Number.isInteger(max);
      step = fine ? (max <= 2 ? 0.05 : 0.1) : 1;
      range.min = '0';
      range.max = String(max > 0 ? max : 1);
      range.step = String(step);
      root.classList.toggle('is-empty', max <= 0);
      root.querySelectorAll('[data-unit]').forEach((u) => (u.textContent = unit));
      maxLabel.textContent = maxText ?? (max > 0 ? `${fmt(max)} ${unit} available` : 'Nothing available');
      // Quick values are exact for kg / L, whole numbers for countable units (packs, bottles…).
      const pick = (x) => (fine ? Math.round(x * 100) / 100 : Math.max(1, Math.round(x)));
      const list = buttons ?? (max > 0 ? [
        { label: '¼', value: pick(max / 4) },
        { label: '½', value: pick(max / 2) },
        { label: '¾', value: pick((max * 3) / 4) },
        { label: 'All', value: max },
      ] : []);
      quick.innerHTML = list
        .filter((q) => q.value >= 0)
        .map((q) => `<button type="button" data-value="${q.value}" aria-label="${q.label}: ${fmt(q.value)} ${unit}">${q.label}</button>`)
        .join('');
      setValue(value, false);
    },
    get value() { return parseFloat(input.value); },
    get max() { return max; },
  };
}
