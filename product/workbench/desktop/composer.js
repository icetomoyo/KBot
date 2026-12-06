import { officeType } from './file-types.js';
import { pathReference } from './path-reference.js';
const textNode = (text) => document.createTextNode(text);
const isPath = (path) => /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path);

function pastePathCandidates(text, uriList) {
  const lines = uriList.trim()
    ? uriList.trim().split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
    : text.trim().split(/\r?\n/).map(line => line.trim().replace(/^"(.*)"$/, '$1'));
  return lines.every(line => isPath(line) || /^file:\/\//i.test(line)) ? lines : [];
}

async function imageRef(source, label) {
  const blob =
    source instanceof Blob
      ? source
      : new Blob([Uint8Array.from(atob(source.split(',')[1]), (c) => c.charCodeAt(0))], {
          type: source.slice(5, source.indexOf(';')),
        });
  if (blob.size > 12 * 1024 * 1024) throw Error('请选择小于 12 MB 的图片');
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    function scaled(max, type) {
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL(type);
    }
    const data = scaled(2560, 'image/png').split(',')[1];
    if (data.length > 16 * 1024 * 1024) throw Error('图片过大，请先缩小');
    return { kind: 'image', label, value: label, data, thumb: scaled(120, 'image/jpeg') };
  } finally {
    bitmap.close();
  }
}

export function composer({ input, menu, call, skills, servers, colleagues, memberRow, group, manageMembers, recentFiles, actor, manage, chat, notice, inspect, changed, keepDraft, onAttachment, onTyping, onDrag }) {
  const refs = new WeakMap();
  const discarded=new Map(), pendingByChat=new Map();
  const paths = pathReference({call, loadPaths});
  const keyHint = document.querySelector('.keyhint');
  const sendHint = () => keyHint.dataset.sendHint || 'Enter 发送 · Shift + Enter 换行';
  let anchor,
    generation = 0,
    trigger, searchTimer;
  function range() {
    const sel = getSelection();
    if (sel.rangeCount && input.contains(sel.anchorNode) && input.contains(sel.focusNode))
      return sel.getRangeAt(0).cloneRange();
    if (anchor && input.contains(anchor.commonAncestorContainer)) return anchor.cloneRange();
    const r = document.createRange();
    r.selectNodeContents(input);
    r.collapse(false);
    return r;
  }
  function chip(ref, editable = true, open) {
    const chip = document.createElement('span');
    chip.className = 'ref-chip ref-' + ref.kind;
    chip.contentEditable = 'false';
    refs.set(chip, ref);
    const path = ref.kind === 'file' || ref.kind === 'folder';
    const mention=ref.kind==='bot' || ref.kind==='all';
    if (!path) chip.title = mention ? ref.label : ref.sourcePath || ref.value;
    chip.dataset.reference = { skill: '/' + ref.value, mcp: '$' + ref.value, bot: '@' + ref.label, all:'@所有人' }[ref.kind] || ref.sourcePath || ref.value;
    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'ref-label';
    label.textContent = { file: '▤ ', folder: '▱ ', skill: '/ ', mcp: 'MCP · ', bot: '@', all:'@', image: '' }[ref.kind] + ref.label;
    const kind=ref.kind==='file' && (ref.documentType || officeType(ref.value));
    if(kind) {
      const badge=document.createElement('span');
      badge.className='document-badge';badge.textContent=kind;
      label.replaceChildren(badge,ref.label);
    }
    if (ref.kind === 'image') {
      const img = document.createElement('img');
      img.src = ref.thumb;
      img.alt = '';
      label.prepend(img);
    }
    function replace(value) {
      if (!input.contains(chip)) return;
      const r = document.createRange();
      r.selectNode(chip);
      put([value], r);
    }
    if (path && (editable || !kind)) {
      label.setAttribute('aria-haspopup', 'dialog');
      label.setAttribute('aria-controls', 'pathReference');
      label.setAttribute('aria-expanded', 'false');
      label.setAttribute('aria-label', (editable ? '编辑' : '查看') + '引用路径：' + ref.label);
      label.onclick = () => {
        hide();
        paths.open(label, ref, editable ? replace : null);
      };
    } else if (ref.kind === 'image' && editable) {
      label.onclick = () => inspect(ref, ref.sourcePath && (() =>
        replace({kind:'file', label:ref.label, value:ref.sourcePath})));
    } else {
      label.onclick = () => open ? open(ref) : ref.kind === 'image' ? inspect(ref) : notice(ref.value);
    }
    chip.append(label);
    if (editable) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', '移除 ' + ref.label);
      remove.onclick = () => {
        const r = document.createRange();
        r.setStartBefore(chip);
        r.collapse(true);
        chip.remove();
        focusRange(r);
        changed();
      };
      chip.append(remove);
    }
    return chip;
  }
  function focusRange(r) {
    input.focus();
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    anchor = r.cloneRange();
  }
  function put(items, r = range(), focus = true) {
    const fragment = document.createDocumentFragment();
    for (const item of items)
      fragment.append(typeof item === 'string' ? textNode(item) : chip(item));
    const last = fragment.lastChild;
    if (!last) return;
    r.deleteContents();
    r.insertNode(fragment);
    r.setStartAfter(last);
    r.collapse(true);
    if (focus) focusRange(r);
    changed();
    if (items.some(item => ['file','folder','image'].includes(item?.kind))) onAttachment?.();
  }
  function parts(node = input) {
    const out = [];
    function add(text) {
      if (typeof out.at(-1) === 'string') out[out.length - 1] += text;
      else if (text) out.push(text);
    }
    function walk(el) {
      for (const [i, n] of [...el.childNodes].entries()) {
        if (refs.has(n)) out.push(refs.get(n));
        else if (n.nodeType === Node.TEXT_NODE) add(n.data);
        else if (n.nodeName === 'BR') add('\n');
        else {
          if (i && /^(DIV|P)$/.test(n.nodeName)) add('\n');
          walk(n);
        }
      }
    }
    walk(node);
    return out;
  }
  function set(items = [],notify=true) {
    container.classList.remove('drag-target');
    paths.close();
    generation++;
    input.replaceChildren(...items.map((p) => (typeof p === 'string' ? textNode(p) : chip(p))));
    anchor = null;
    hide();
    if(notify)changed();
  }
  function hide() {
    menu.hidden = true;
    keyHint.textContent = sendHint();
    trigger = null;
    clearTimeout(searchTimer);
    document.getElementById('attachments').setAttribute('aria-expanded', 'false');
  }
  function show() {
    anchor = range();
    menu.replaceChildren();
    menu.hidden = false;
    document.getElementById('attachments').setAttribute('aria-expanded', 'true');
    const token = trigger;
    const resources = !token || token.mark === '$';
    keyHint.textContent = token ? '↑ ↓ 选择 · Enter / Tab 插入 · Esc 关闭' : sendHint();
    const query = token?.filter || '';
    const match = (text) => text.toLowerCase().includes(query.toLowerCase());
    const insertion = token?.range || anchor;
    const heading = (text) => {
      const h = document.createElement('small');
      h.textContent = text;
      menu.append(h);
    };
    const button = (label, fn, id, title) => {
      const b = document.createElement('button');
      b.type = 'button';
      if (id) b.id = id;
      b.textContent = label;
      if (title) b.title = title;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = fn;
      menu.append(b);
      return b;
    };
    function choose(ref) {
      hide();
      put([ref, ' '], insertion);
    }
    if (token?.mark === '@') {
      const bots = colleagues(query), limit = token.limit || 12;
      const everyone=group() && (match('所有人') || match('all'));
      heading(group() ? (bots.length || everyone ? '本群成员' : '本群没有匹配成员') : (bots.length ? '可协作的同事' : '没有匹配的同事'));
      if(everyone) button('@所有人',()=>choose({kind:'all',value:'all',label:'所有人'}));
      for (const b of bots.slice(0, limit)) {
        const row = button('', () => choose({ kind: 'bot', label: b.name, value: b.id }), null, b.role);
        row.className = 'team-option'; row.dataset.botId = b.id; row.append(...memberRow(b));
      }
      if (bots.length > limit) button('更多同事…', () => {
        token.limit = limit + 12; show();
        menu.querySelector('.highlighted')?.classList.remove('highlighted');
        const next = menu.querySelectorAll('.team-option')[limit];
        next.classList.add('highlighted'); next.scrollIntoView({block: 'nearest'});
      });
      if (group()) button('管理群成员…', () => {
        const end = insertion.cloneRange(), id = chat();
        end.collapse(false); hide();
        manageMembers(query, () => {
          if (chat() === id && input.contains(end.startContainer)) { focusRange(end); complete(); }
        });
      });
    }
    if (!token || token.mark==='/') {
      const matches=skills().filter(s=>match(s.name) || match(s.description) || match('技能') || match('skill'));
      if(matches.length) heading('技能');
      for(const s of matches) {
        const row=button('/ '+s.name,()=>choose({kind:'skill',label:s.name,value:s.name}),null,s.description);
        const info=document.createElement('small');
        info.className='skill-description';
        info.textContent=({workbench:'工作台',shared:'共享',project:'项目',legacy:'已登记'})[s.source]+' · '+s.description;
        row.append(info);
      }
    }
    if (!token || token.mark==='$') {
      const matches=servers().filter(name=>match(name) || match('MCP'));
      if(matches.length) heading('MCP 服务');
      for(const name of matches) button('MCP · '+name,()=>choose({kind:'mcp',label:name,value:name}));
    }
    const paths = new Set();
    const fileSection = document.createElement('div');
    menu.append(fileSection);
    const addFile = (path, source) => {
      if (paths.has(path)) return;
      if (!paths.size) {
        const h = document.createElement('small');
        h.textContent = '文件与目录';
        fileSection.append(h);
      }
      paths.add(path);
      const name = path.split(/[\\/]/).pop() || path;
      const option = button(name, () => insertAsync(() => loadPaths([path]), insertion), null, source + ' · ' + path);
      const format=officeType(path);
      if(format) {
        const badge=document.createElement('span');
        badge.className='document-badge';badge.textContent=format;option.prepend(badge);
      }
      fileSection.append(option);
    };
    if (token?.mark === '$') {
      for (const path of recentFiles().filter(match).slice(0, 12)) addFile(path, '本对话');
      if (isPath(query)) addFile(query, '输入的路径');
      clearTimeout(searchTimer);
      token.loading = true;
      searchTimer = setTimeout(async () => {
        try {
          const files = await call('mentionFiles', { chat: chat(), actor: actor(), query });
          if (trigger !== token) return;
          const previous = menu.querySelector('.highlighted');
          for (const path of files) addFile(path, 'Bot 工作目录');
          if (files.length && previous?.id === 'attach' && !token.navigated) {
            previous.classList.remove('highlighted');
            menu.querySelector('button')?.classList.add('highlighted');
          }
        } catch (error) { if (trigger === token) notice(error.message); }
        finally {
          token.loading = false;
          if (trigger === token && token.acceptWhenReady) menu.querySelector('.highlighted')?.click();
        }
      }, 80);
    }
    if (resources) {
      button('选择文件或图片…', () => pick('pickFiles', insertion), 'attach');
      button('选择文件夹…', () => pick('pickFolder', insertion));
    }
    if (!skills().length && token?.mark === '/') heading('尚未添加技能');
    if (token?.mark !== '@' && !query) button(token?.mark === '/' ? '管理技能…' : '管理技能与 MCP…', () => { hide(); manage(); });
    if (token?.mark === '/' && query && !menu.querySelector('button')) heading('没有匹配的技能');
    menu.querySelector('button')?.classList.add('highlighted');
  }
  async function loadPaths(paths) {
    const items = [];
    for (const path of paths) {
      const ref = await call('describePath', path);
      items.push(ref.kind === 'image'
        ? {...await imageRef(ref.source, ref.label), sourcePath:ref.value}
        : ref);
    }
    return items;
  }
  async function insertAsync(work, insertion = trigger?.range || range(), marker) {
    const id = chat(),
      epoch = generation,
      version = discarded.get(id),
      r = insertion;
    hide();
    pendingByChat.set(id,(pendingByChat.get(id) || 0)+1);
    changed();
    try {
      const items = await work();
      if (!items.length || discarded.get(id)!==version) return;
      if (id !== chat() || input.inert) keepDraft(id, items);
      else if (marker && input.contains(marker)) {
        if (insertion.collapsed) r.setStartBefore(marker);
        r.setEndBefore(marker);
        put(items, r, false);
      } else if (epoch === generation && !marker)
        put(items, input.contains(r.commonAncestorContainer) ? r : range());
      else if (epoch !== generation) put(items);
    } catch (e) {
      notice(e.message);
    } finally {
      marker?.remove();
      const count=pendingByChat.get(id)-1;
      if (count) pendingByChat.set(id,count);
      else {pendingByChat.delete(id);discarded.delete(id);}
      changed();
    }
  }
  function pick(op, insertion) {
    return insertAsync(async () => loadPaths(await call(op)), insertion);
  }
  function filePaths(items) {
    return items.map(file => window.kbot.droppedPaths([file])[0]);
  }
  async function files(items, paths = filePaths(items)) {
    const result = [];
    for (const [index, f] of items.entries()) {
      const path = paths[index];
      if (path) result.push(...(await loadPaths([path])));
      else if (f.type.startsWith('image/'))
        result.push(
          await imageRef(f, f.name === 'image.png' ? '粘贴的图片' : f.name || '粘贴的图片')
        );
      else throw Error('无法取得文件路径，请使用「文件或图片」选择它');
    }
    return result;
  }
  input.onpaste = (e) => {
    const data = e.clipboardData;
    if (!data) return;
    e.preventDefault();
    const items = Array.from(data.files);
    let text = data.getData('text/plain');
    const uriList = data.getData('text/uri-list');
    const hasFiles = items.length || Array.from(data.types || []).includes('Files');
    if (!text && !uriList && !hasFiles) {
      const html = data.getData('text/html');
      if (html) {
        const template = document.createElement('template');
        template.innerHTML = html;
        template.content.querySelectorAll('script,style,template,head,noscript,[hidden]').forEach(el => el.remove());
        text = parts(template.content).join('');
        if (!text) return;
      }
    }
    const literal = text || uriList;
    const candidates = pastePathCandidates(text, uriList);
    const insertion = range();
    if (literal && !hasFiles && !candidates.length) {
      hide();
      put([literal], insertion);
      complete();
      return;
    }
    // Subsequent pastes and typing go after this one, even if file I/O finishes later.
    const marker = document.createComment('paste');
    const caret = insertion.cloneRange();
    caret.collapse(false);
    caret.insertNode(marker);
    caret.setStartAfter(marker);
    caret.collapse(true);
    focusRange(caret);
    void insertAsync(async () => {
      const direct = filePaths(items);
      if (items.length && items.every((file, index) => direct[index] || file.type.startsWith('image/')))
        return files(items, direct);
      if (candidates.length) {
        try {
          const paths = await call('pastedPaths', candidates);
          return paths.length ? await loadPaths(paths) : [literal];
        } catch {
          // Turning selected text into a file reference is optional.
          return [literal];
        }
      }
      try {
        const c = await call('clipboardRefs', {readImage: !items.length && !literal});
        if (c.paths?.length) {
          const names = c.paths.map(path => path.split(/[\\/]/).at(-1));
          if (items.every(file => names.includes(file.name))) return await loadPaths(c.paths);
        }
        if (c.source) return [await imageRef(c.source, '粘贴的图片')];
      } catch (error) {
        if (!literal) throw error;
      }
      if (literal) return [literal];
      return items.length ? files(items) : [];
    }, insertion, marker).then(() => { if (input === document.activeElement) complete(); });
  };
  input.addEventListener('copy', (e) => {
    const r = range();
    if (r.collapsed) return;
    const content = r.cloneContents();
    if (!content.querySelector('.ref-chip')) return;
    for (const c of content.querySelectorAll('.ref-chip'))
      c.replaceWith(textNode(c.dataset.reference));
    e.clipboardData.setData('text/plain', parts(content).join(''));
    e.preventDefault();
  });
  const container = input.closest('#workspace');
  const composerPanel = input.closest('#composer');
  container.addEventListener('dragover', (e) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      if (composerPanel.hidden) { e.dataTransfer.dropEffect = 'none'; return; }
      if (!container.classList.contains('drag-target')) onDrag?.(true);
      container.classList.add('drag-target');
    }
  });
  container.addEventListener('dragleave', (e) => {
    if (container.classList.contains('drag-target') && !container.contains(e.relatedTarget)) {
      container.classList.remove('drag-target');
      onDrag?.(false);
    }
  });
  container.addEventListener('drop', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    container.classList.remove('drag-target');onDrag?.(false);
    e.preventDefault();
    if (composerPanel.hidden) return;
    const items = Array.from(e.dataTransfer.files);
    if (items.length) void insertAsync(() => files(items));
  });
  document.addEventListener('selectionchange', () => {
    const sel = getSelection();
    if (sel.rangeCount && input.contains(sel.anchorNode) && input.contains(sel.focusNode)) {
      anchor = sel.getRangeAt(0).cloneRange();
      if (trigger && (!anchor.collapsed || anchor.startContainer !== trigger.range.endContainer ||
          anchor.startOffset !== trigger.range.endOffset)) hide();
    }
  });
  function complete() {
    const r = range();
    const match =
      r.collapsed &&
      r.startContainer.nodeType === 3 &&
      r.startContainer.textContent.slice(0, r.startOffset).match(/(?:^|[\s\p{Script=Han}，。！？、：（(])([/@$／＠＄])([^\s@＠$＄／]*)$/u);
    const mark = match && match[1].normalize('NFKC');
    // Leave currency amounts as ordinary input so Enter sends the message.
    if (match && !(mark === '$' && /^[\d.,]+$/u.test(match[2].normalize('NFKC')))) {
      const lookup = r.cloneRange();
      lookup.setStart(r.startContainer, r.startOffset - match[2].length - 1);
      trigger = { range: lookup, filter: match[2], mark };
      show();
    } else hide();
  }
  input.oninput = (e) => {
    onTyping?.(e.isComposing);
    changed();
    if (e.isComposing) hide();
    else complete();
  };
  input.addEventListener('compositionstart', () => onTyping?.(true));
  input.addEventListener('compositionend', () => {onTyping?.(false);complete();});
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || menu.hidden || e.target.closest('button')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      hide();
    }
    const options = [...menu.querySelectorAll('button')];
    const index = options.findIndex((b) => b.classList.contains('highlighted'));
    if (trigger?.mark === '@' && !options.length && e.key === 'Enter') {
      e.preventDefault(); e.stopImmediatePropagation(); return;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && index >= 0 && trigger) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (trigger.loading && trigger.filter && !trigger.navigated && options[index].id === 'attach')
        trigger.acceptWhenReady = true;
      else options[index].click();
      return;
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && options.length) {
      e.preventDefault();
      e.stopImmediatePropagation();
      options[index]?.classList.remove('highlighted');
      const next = options[(index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length];
      if (trigger) trigger.navigated = true;
      next.classList.add('highlighted');
      next.scrollIntoView({ block: 'nearest' });
    }
  }, true);
  menu.onkeydown = (e) => {
    const buttons = [...menu.querySelectorAll('button')];
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      hide();
      input.focus();
    }
    if (/^Arrow(Up|Down)$/.test(e.key)) {
      e.preventDefault();
      buttons[(i + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }
  };
  document.addEventListener('pointerdown', (e) => {
    if (
      !menu.hidden &&
      !menu.contains(e.target) &&
      e.target.id !== 'attachments' &&
      !input.contains(e.target)
    )
      hide();
  });
  document.getElementById('attachments').onclick = () => (menu.hidden ? show() : hide());
  return {
    parts,
    discardPending(id){if(pendingByChat.has(id))discarded.set(id,(discarded.get(id) || 0)+1);},
    set,
    chip,
    hide,
    get pending() {
      return pendingByChat.get(chat()) || 0;
    },
  };
}
