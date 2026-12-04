// Styled dropdowns.
// Every <select class="select"> keeps working as a normal form field (values, change events,
// FormData), but what people see and click is a designed button + list in the system's style,
// so all dropdowns look the same in every browser. A disabled + hidden first option
// (value="") is shown as grey placeholder text and is never offered as a choice.

const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const indexDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
let openCtl = null;
let uid = 0;

// Filter boxes in a toolbar keep one width, sized to their longest choice (in bold, the way a
// switched-on filter is shown), so picking a choice never makes the boxes next to it move.
/** A category color on an <option> or <optgroup> (data-color="#rrggbb"), if any. */
const colorOf = (node) => { const c = node?.dataset?.color || ''; return /^#[0-9a-f]{6}$/i.test(c) ? c : ''; };

let measureCtx = null;
function textWidth(text, font) {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function enhance(sel) {
  if (sel._styled) return;
  sel._styled = true;
  if (!sel.id) sel.id = `sel-${++uid}`;
  const id = sel.id;

  const wrap = document.createElement('div');
  wrap.className = 'select-wrap';
  sel.parentNode.insertBefore(wrap, sel);
  wrap.appendChild(sel);
  sel.classList.add('select-native');
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'select select-trigger';
  btn.setAttribute('role', 'combobox');
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<span class="select-text"></span>';
  const forLabel = document.querySelector(`label[for="${sel.id}"]`);
  const wrapLabel = forLabel ? null : sel.closest('label');
  const label = forLabel;
  if (wrapLabel) {
    btn.setAttribute('aria-label', (wrapLabel.querySelector('.sr-only')?.textContent || sel.getAttribute('aria-label') || '').trim());
  } else if (label) {
    if (!label.id) label.id = `${id}-label`;
    btn.setAttribute('aria-labelledby', `${label.id} ${id}-value`);
    if (label.getAttribute('for') === sel.id) {
      label.addEventListener('click', (e) => { e.preventDefault(); btn.focus(); });
    }
  } else if (sel.getAttribute('aria-label')) {
    btn.setAttribute('aria-label', sel.getAttribute('aria-label'));
  }
  btn.querySelector('.select-text').id = `${id}-value`;
  wrap.appendChild(btn);

  // The real <select> stays hidden. A click on the label around it (or inside the open list,
  // which sits in that label) would otherwise open the browser's own plain list, so those
  // clicks go to the designed box instead.
  (wrapLabel || label)?.addEventListener('click', (e) => {
    if (btn.contains(e.target)) return;
    e.preventDefault();
    if (!list.contains(e.target)) btn.focus();
  });
  sel.addEventListener('mousedown', (e) => { e.preventDefault(); btn.focus(); });
  sel.addEventListener('focus', () => btn.focus());
  sel.addEventListener('keydown', (e) => e.preventDefault());

  const list = document.createElement('div');
  list.className = 'select-list';
  list.id = `${id}-list`;
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  btn.setAttribute('aria-controls', list.id);
  wrap.appendChild(list);
  sel._trigger = btn;

  let active = -1;
  let typed = '';
  let typedAt = 0;
  const options = () => [...list.querySelectorAll('[role=option]:not([aria-disabled=true])')];

  function sync() {
    const opt = sel.options[sel.selectedIndex];
    const text = btn.querySelector('.select-text');
    text.textContent = opt ? opt.textContent : '';
    const color = colorOf(opt);
    btn.classList.toggle('has-color', Boolean(color));
    if (color) btn.style.setProperty('--cat', color); else btn.style.removeProperty('--cat');
    btn.classList.toggle('is-placeholder', !opt || (opt.value === '' && opt.disabled));
    btn.disabled = sel.disabled;
  }

  function render() {
    let html = '';
    let n = 0;
    const optHtml = (o) => {
      if (o.hidden) return '';
      const i = n++;
      const selected = o.selected && !(o.value === '' && o.disabled);
      const color = colorOf(o);
      return `<div class="select-option${selected ? ' is-selected' : ''}${color ? ' has-color' : ''}" role="option" id="${id}-opt-${i}" data-index="${o.index}"
        aria-selected="${selected}"${o.disabled ? ' aria-disabled="true"' : ''}>${color ? `<span class="cat-dot" style="--cat:${color}" aria-hidden="true"></span>` : ''}${escHtml(o.textContent)}</div>`;
    };
    for (const child of sel.children) {
      if (child.tagName === 'OPTGROUP') {
        const inner = [...child.children].map(optHtml).join('');
        const gc = colorOf(child);
        if (inner) html += `<div class="select-group" role="presentation">${gc ? `<span class="cat-dot" style="--cat:${gc}" aria-hidden="true"></span>` : ''}${escHtml(child.label)}</div>${inner}`;
      } else {
        html += optHtml(child);
      }
    }
    list.innerHTML = html || '<div class="select-empty">Nothing to choose yet</div>';
  }

  function place() {
    const r = btn.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 200 && above > below;
    const room = Math.max(120, Math.min(300, up ? above : below));
    list.style.left = `${r.left}px`;
    list.style.minWidth = `${Math.max(r.width, 180)}px`;          // at least as wide as the box,
    list.style.maxWidth = `${Math.max(r.width, window.innerWidth - r.left - 12)}px`;  // wider if a choice is long
    list.style.maxHeight = `${room}px`;
    list.style.top = up ? '' : `${r.bottom + 4}px`;
    list.style.bottom = up ? `${window.innerHeight - r.top + 4}px` : '';
    list.classList.toggle('opens-up', up);
  }

  function setActive(i, scroll = true) {
    const opts = options();
    if (!opts.length) return;
    active = Math.max(0, Math.min(i, opts.length - 1));
    opts.forEach((o, k) => o.classList.toggle('is-active', k === active));
    btn.setAttribute('aria-activedescendant', opts[active].id);
    if (scroll) {   // scroll only the list, never the page behind it
      const o = opts[active];
      if (o.offsetTop < list.scrollTop) list.scrollTop = o.offsetTop - 4;
      else if (o.offsetTop + o.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = o.offsetTop + o.offsetHeight - list.clientHeight + 4;
    }
  }

  function open() {
    if (sel.disabled) return;
    if (openCtl && openCtl !== ctl) openCtl.close();
    render();
    list.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    wrap.classList.add('is-open');
    place();
    const opts = options();
    const cur = opts.findIndex((o) => o.classList.contains('is-selected'));
    setActive(cur >= 0 ? cur : 0);
    openCtl = ctl;
  }

  function close(focus = false) {
    if (list.hidden) return;
    list.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    btn.removeAttribute('aria-activedescendant');
    wrap.classList.remove('is-open');
    if (openCtl === ctl) openCtl = null;
    if (focus) btn.focus();
  }

  function choose(el) {
    if (!el || el.getAttribute('aria-disabled') === 'true') return;
    const idx = Number(el.dataset.index);
    const changed = sel.selectedIndex !== idx;
    indexDesc.set.call(sel, idx);
    sync();
    close(true);
    if (changed) {
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  btn.addEventListener('click', () => (list.hidden ? open() : close()));
  btn.addEventListener('keydown', (e) => {
    const isOpen = !list.hidden;
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key) && !isOpen) {
      e.preventDefault(); open(); return;
    }
    if (!isOpen) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(options().length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(options()[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') { close(); }
    else if (e.key.length === 1) {
      const now = Date.now();
      typed = now - typedAt > 700 ? e.key.toLowerCase() : typed + e.key.toLowerCase();
      typedAt = now;
      const k = options().findIndex((o) => o.textContent.trim().toLowerCase().startsWith(typed));
      if (k >= 0) setActive(k);
    }
  });
  list.addEventListener('mousedown', (e) => e.preventDefault());   // keep focus on the button
  list.addEventListener('click', (e) => { e.preventDefault(); choose(e.target.closest('[role=option]')); });
  list.addEventListener('mousemove', (e) => {
    const o = e.target.closest('[role=option]:not([aria-disabled=true])');
    if (o) setActive(options().indexOf(o), false);
  });

  function fit() {
    if (!wrap.closest('.toolbar')) return;
    const cs = getComputedStyle(btn);
    const font = `700 ${cs.fontSize} ${cs.fontFamily}`;
    const dot = 0.62 * (parseFloat(cs.fontSize) || 16) + 7;   // room for a category color square
    const widest = Math.max(0, ...[...sel.options].filter((o) => !o.hidden).map((o) => textWidth(o.textContent.trim(), font) + (colorOf(o) ? dot : 0)));
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const w = Math.min(Math.max(widest + pad + 4, 9 * rem), 19 * rem);
    wrap.style.width = `${Math.ceil(w)}px`;
  }
  wrap._fit = fit;

  // Stay in step with code that changes the <select> directly.
  Object.defineProperty(sel, 'value', {
    configurable: true,
    get() { return valueDesc.get.call(this); },
    set(v) { valueDesc.set.call(this, v); sync(); },
  });
  Object.defineProperty(sel, 'selectedIndex', {
    configurable: true,
    get() { return indexDesc.get.call(this); },
    set(v) { indexDesc.set.call(this, v); sync(); },
  });
  sel.addEventListener('change', sync);
  new MutationObserver((muts) => {
    sync();
    if (muts.some((m) => m.type === 'childList')) fit();
  }).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'selected'] });
  sel.form?.addEventListener('reset', () => setTimeout(sync, 0));

  // Follow the box when the page scrolls; close once it is off screen.
  function follow() {
    const r = btn.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) close();
    else place();
  }
  const ctl = { close, follow };
  sync();
  requestAnimationFrame(fit);
  document.fonts?.ready.then(fit);
}

/** Turn every .select on the page (and any added later) into a styled dropdown. */
export function styleSelects(root = document) {
  root.querySelectorAll('select.select').forEach(enhance);
}

new MutationObserver((muts) => {
  for (const m of muts) {
    for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches?.('select.select')) enhance(n);
      else n.querySelectorAll?.('select.select').forEach(enhance);
    }
  }
}).observe(document.documentElement, { childList: true, subtree: true });

// Close an open list when clicking elsewhere or resizing; keep it next to its box while scrolling.
document.addEventListener('pointerdown', (e) => {
  if (openCtl && !e.target.closest('.select-wrap.is-open')) openCtl.close();
}, true);
document.addEventListener('scroll', (e) => {
  if (openCtl && !(e.target instanceof Element && e.target.closest('.select-list'))) openCtl.follow();
}, true);
window.addEventListener('resize', () => openCtl?.close());
