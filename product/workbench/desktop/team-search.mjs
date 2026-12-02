import { pinyin } from './vendor/pinyin/index.mjs';
import { archiveSearch } from './archive-search.mjs';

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

export function directory({ entries, recent, icon, openChat, ...archiveOptions }) {
  const dialog = document.getElementById('directory'), input = dialog.querySelector('input');
  const list = dialog.querySelector('[role=listbox]'), caption = dialog.querySelector('p');
  let filter, cursor, limit, items;
  const tabs = [...dialog.querySelectorAll('[data-filter]')];
  const panes=[...dialog.querySelectorAll('[data-pane]')], archive=archiveSearch({dialog,input,caption,...archiveOptions});
  const searches={team:'',messages:'',files:''};
  let pane='team';
  function changePane(next) {
    searches[pane]=input.value; pane=next;
    for(const tab of panes) {
      const active=tab.dataset.pane===next;
      tab.setAttribute('aria-selected',active);tab.tabIndex=active?0:-1;
    }
    input.value=searches[next] || '';
    input.placeholder={team:'搜名称、拼音或职责',messages:'搜历史消息，至少两个字符',files:'搜文件名或交付关键词'}[next];
    input.setAttribute('aria-label',{team:'搜索同事或群聊',messages:'搜索历史消息',files:'搜索交付文件'}[next]);
    input.setAttribute('aria-controls',next==='team'?'directoryRows':'archiveRows');
    input.setAttribute('aria-haspopup',next==='files'?'grid':'listbox');
    list.hidden=dialog.querySelector('.team-tabs').hidden=next!=='team';
    const other=dialog.querySelector('#archiveRows');
    other.hidden=next==='team';other.setAttribute('role',next==='files'?'grid':'listbox');
    dialog.querySelector('#directoryBotField').hidden=next!=='files';
    dialog.querySelector('.more-results').hidden=true;
    dialog.querySelector('footer').textContent='↑ ↓ 选择 · Enter '+(next==='files'?'预览文件':next==='messages'?'定位消息':'打开对话')+' · Esc 返回';
    archive.activate(next);
    if(next==='team')reset(filter);else {archive.search();input.focus();}
  }
  for(const [i,tab] of panes.entries()) {
    tab.onclick=()=>changePane(tab.dataset.pane);
    tab.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
      e.preventDefault();
      const target=panes[(i+panes.length+(e.key==='ArrowRight'?1:-1))%panes.length];
      changePane(target.dataset.pane);target.focus();
    };
  }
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
  input.oninput = () => pane==='team'?reset(filter):archive.search(true);
  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.altKey || !input.value) && ['ArrowLeft','ArrowRight'].includes(e.key)) {
      e.preventDefault();changePane(panes[(panes.findIndex(t=>t.dataset.pane===pane)+panes.length+(e.key==='ArrowRight'?1:-1))%panes.length].dataset.pane);return;
    }
    if(pane!=='team') {archive.key(e);return;}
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
  dialog.addEventListener('close',()=>archive.invalidate());
  return (f='') => {
    if (!dialog.open) dialog.showModal();
    for(const key of Object.keys(searches)) searches[key]='';
    input.value=''; filter=['direct','group'].includes(f)?f:'';
    changePane(f==='files'?'files':'team');
  };
}
