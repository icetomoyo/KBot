import { pinyin } from './vendor/pinyin/index.mjs';

const normalize = (s) => (s || '').normalize('NFKC').toLowerCase().trim();
const pronunciations = new Map();
function phonetics(name) {
  if (!pronunciations.has(name)) {
    const syllables = pinyin(name, { toneType: 'none', type: 'array' }).map(normalize).filter(Boolean);
    pronunciations.set(name, [syllables.join(''), syllables.map((s) => s[0]).join('')]);
  }
  return pronunciations.get(name);
}
export function findTeam(items, query, recent = []) {
  const term = normalize(query), latin = term.replace(/\s/g, '');
  const ranks = new Map(recent.map((id, i) => [id, i]));
  function score(item) {
    if (!term) return 1;
    const name = normalize(item.name);
    if (name === term) return 7;
    if (name.startsWith(term)) return 6;
    if (name.includes(term)) return 5;
    if (/^[a-z]+$/.test(latin) && phonetics(item.name).some((p) => p.startsWith(latin))) return 4;
    return normalize(item.role).includes(term) ? 2 : 0;
  }
  return items.map((item) => ({ item, score: score(item), rank: ranks.get(item.id) ?? Infinity }))
    .filter((v) => v.score).sort((a, b) => b.score - a.score || a.rank - b.rank ||
      a.item.name.localeCompare(b.item.name, 'zh-CN') || a.item.id.localeCompare(b.item.id))
    .map((v) => v.item);
}

export function resultLabel(name, role) {
  const line = document.createElement('span'), title = document.createElement('b'), detail = document.createElement('small');
  line.className = 'team-label';
  title.className = 'team-name';
  title.textContent = name;
  detail.textContent = role;
  line.append(title, detail);
  return line;
}

export function directory({ entries, recent, icon, openChat }) {
  const dialog = document.getElementById('directory'), input = dialog.querySelector('input');
  const list = dialog.querySelector('[role=listbox]'), caption = dialog.querySelector('p');
  let filter, cursor, limit, items;
  const tabs = [...dialog.querySelectorAll('[data-filter]')];
  function paint() {
    const q = input.value.trim();
    items = findTeam(entries().filter((o) => !filter || o.kind === filter), q, recent());
    if (!q && !filter && items.some((o) => recent().includes(o.id))) items = items.filter((o) => recent().includes(o.id));
    caption.textContent = !q && !filter && recent().some((id) => items.some((o) => o.id === id)) ? '最近打开' : items.length + ' 个结果';
    list.replaceChildren();
    items.slice(0, limit).forEach((o,i) => {
      const b = document.createElement('button');
      b.id = 'directory-option-' + i;
      b.type = 'button'; b.tabIndex = -1; b.setAttribute('role','option');
      b.append(icon(o), resultLabel(o.name, o.role || (o.kind === 'group' ? '群聊' : '具名同事')));
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => select(o);
      list.append(b);
    });
    if (!items.length) list.textContent = '没有匹配结果，试试名字或职责。';
    dialog.querySelector('.more-results').hidden = items.length <= limit;
    highlight(false);
  }
  function highlight(scroll) {
    for (const [i,b] of [...list.children].entries()) b.setAttribute('aria-selected', i === cursor);
    const b = list.children[cursor];
    if (b) { input.setAttribute('aria-activedescendant', b.id); if (scroll) b.scrollIntoView({block:'nearest'}); }
    else input.removeAttribute('aria-activedescendant');
  }
  function reset(f) {
    filter = f; cursor = 0; limit = 20;
    for (const b of tabs) b.setAttribute('aria-pressed', b.dataset.filter === f);
    paint(); list.scrollTop = 0; input.focus();
  }
  function select(o) { dialog.close(); openChat(o.id); }
  input.oninput = () => reset(filter);
  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); if (items[cursor]) select(items[cursor]); }
    if (['ArrowUp','ArrowDown'].includes(e.key)) {
      e.preventDefault(); cursor = Math.max(0, Math.min(items.length - 1, cursor + (e.key === 'ArrowUp' ? -1 : 1)));
      if (cursor >= limit) { limit += 20; paint(); }
      highlight(true);
    }
  };
  for (const b of tabs) b.onclick = () => reset(b.dataset.filter);
  dialog.querySelector('.more-results').onclick = () => { cursor = limit; limit += 20; paint(); highlight(true); input.focus(); };
  dialog.querySelector('.close-directory').onclick = () => dialog.close();
  return (f='') => { if (!dialog.open) dialog.showModal(); input.value = ''; reset(f); };
}
