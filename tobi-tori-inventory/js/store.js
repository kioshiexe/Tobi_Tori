// Shared state for the dashboard: signed-in user, today's date,
// ingredient and category caches, and a simple "something changed" signal.
import { api } from './api.js?v=2.19';
import { setCategoryColors, catDot, catColor } from './ui.js?v=2.19';

export const store = {
  user: null,
  today: null,          // 'YYYY-MM-DD' in the kitchen's time zone (from the server)
  soonDays: 7,
  planDays: 7,          // usage forecast: how many days ahead it looks
  forecastDays: 28,     // usage forecast: how many past days it learns from
  categories: [],
  ingredients: [],
  stats: null,          // latest overview counts (sidebar status, badges)

  isAdmin() {
    return this.user?.role === 'admin';
  },
  ingredient(id) {
    return this.ingredients.find((i) => i.id === Number(id)) || null;
  },
  async loadCategories() {
    const res = await api.get('categories.php');
    this.categories = res.categories;
    setCategoryColors(this.categories);
    return this.categories;
  },
  async loadIngredients() {
    const res = await api.get('ingredients.php');
    this.ingredients = res.ingredients;
    this.soonDays = res.soon_days ?? this.soonDays;
    this.planDays = res.plan_days ?? this.planDays;
    this.forecastDays = res.forecast_days ?? this.forecastDays;
    return this.ingredients;
  },
  ingredientByName(name) {
    const n = String(name || '').trim().toLowerCase();
    return n ? this.ingredients.find((i) => i.name.toLowerCase() === n) || null : null;
  },
};

/** The category color square for an ingredient (by id or name), with the category as its tooltip. */
export function ingDot(idOrName) {
  const i = typeof idOrName === 'number' ? store.ingredient(idOrName) : store.ingredientByName(idOrName);
  return i ? catDot(i.category_id, i.category) : '';
}

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);

/** Call after any create / edit / delete so every view refreshes its data. */
export async function changed() {
  try { await store.loadIngredients(); } catch { /* the panels show their own errors */ }
  for (const fn of listeners) await fn();
}

export function go(panel, params = null) {
  const q = params ? `?${new URLSearchParams(params)}` : '';
  location.hash = `${panel}${q}`;
}

/** <option> list grouped by category, used by the stock and expiry dialogs. */
export function ingredientOptions(selectedId = null, placeholder = 'Choose an ingredient') {
  const groups = new Map();
  for (const i of store.ingredients) {
    if (!groups.has(i.category)) groups.set(i.category, []);
    groups.get(i.category).push(i);
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Placeholder text only: it can't be picked and isn't offered in the list.
  let html = `<option value="" disabled${selectedId ? '' : ' selected'} hidden>${placeholder}</option>`;
  for (const [cat, items] of groups) {
    const color = catColor(items[0]?.category_id) || '';
    html += `<optgroup label="${esc(cat)}" data-color="${color}">`;
    for (const i of items) {
      html += `<option value="${i.id}" data-color="${color}"${i.id === Number(selectedId) ? ' selected' : ''}>${esc(i.name)}</option>`;
    }
    html += '</optgroup>';
  }
  return html;
}
