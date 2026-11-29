const textNode = (text) => document.createTextNode(text);
const pathList = (text) =>
  text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/^"(.*)"$/, '$1'));
const isPath = (path) => /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path);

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

export function composer({ input, menu, call, skills, chat, notice, inspect, changed, keepDraft }) {
  const refs = new WeakMap();
  let anchor,
    pending = 0,
    generation = 0,
    slash;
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
    chip.title = ref.value;
    chip.dataset.reference = ref.kind === 'skill' ? '/' + ref.value : ref.value;
    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'ref-label';
    label.textContent = { file: '▤ ', folder: '▱ ', skill: '/ ', image: '' }[ref.kind] + ref.label;
    if (ref.kind === 'image') {
      const img = document.createElement('img');
      img.src = ref.thumb;
      img.alt = '';
      label.prepend(img);
    }
    label.onclick = () =>
      open ? open(ref) : ref.kind === 'image' ? inspect(ref) : notice(ref.value);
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
  function put(items, r = range()) {
    const fragment = document.createDocumentFragment();
    for (const item of items)
      fragment.append(typeof item === 'string' ? textNode(item) : chip(item));
    const last = fragment.lastChild;
    if (!last) return;
    r.deleteContents();
    r.insertNode(fragment);
    r.setStartAfter(last);
    r.collapse(true);
    focusRange(r);
    changed();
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
  function set(items = []) {
    generation++;
    input.replaceChildren(...items.map((p) => (typeof p === 'string' ? textNode(p) : chip(p))));
    anchor = null;
    hide();
  }
  function hide() {
    menu.hidden = true;
    slash = null;
    document.getElementById('attachments').setAttribute('aria-expanded', 'false');
  }
  function show(onlySkills = false) {
    anchor = range();
    menu.replaceChildren();
    menu.hidden = false;
    document.getElementById('attachments').setAttribute('aria-expanded', 'true');
    const button = (label, fn, id) => {
      const b = document.createElement('button');
      b.type = 'button';
      if (id) b.id = id;
      b.textContent = label;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = fn;
      menu.append(b);
    };
    if (!onlySkills) {
      button('文件或图片…', () => pick('pickFiles'), 'attach');
      button('文件夹…', () => pick('pickFolder'));
    }
    const names = skills().filter(
      (n) => !slash || n.toLowerCase().includes(slash.filter.toLowerCase())
    );
    if (names.length) {
      const h = document.createElement('small');
      h.textContent = '技能';
      menu.append(h);
    }
    for (const name of names)
      button('/ ' + name, () => {
        const r = slash?.range || range();
        hide();
        put([{ kind: 'skill', label: name, value: name }, ' '], r);
      });
    if (onlySkills && !names.length) hide();
  }
  async function loadPaths(paths) {
    const items = [];
    for (const path of paths) {
      const ref = await call('describePath', path);
      items.push(ref.kind === 'image' ? await imageRef(ref.source, ref.label) : ref);
    }
    return items;
  }
  async function insertAsync(work) {
    const id = chat(),
      epoch = generation,
      r = range();
    hide();
    pending++;
    changed();
    try {
      const items = await work();
      if (!items.length) return;
      if (id !== chat()) keepDraft(id, items);
      else if (epoch === generation)
        put(items, input.contains(r.commonAncestorContainer) ? r : range());
      else put(items);
    } catch (e) {
      notice(e.message);
    } finally {
      pending--;
      changed();
    }
  }
  function pick(op) {
    return insertAsync(async () => loadPaths(await call(op)));
  }
  async function files(items) {
    const result = [];
    for (const f of items) {
      const [path] = window.kbot.droppedPaths([f]);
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
    e.preventDefault();
    const data = e.clipboardData,
      items = Array.from(data.files),
      text = data.getData('text/plain');
    if (items.length) void insertAsync(() => files(items));
    else if (text && pathList(text).every(isPath)) {
      void insertAsync(async () => {
        try {
          return await loadPaths(pathList(text));
        } catch {
          return [text];
        }
      });
    } else if (text) put([text]);
    else
      void insertAsync(async () => {
        const c = await call('clipboardRefs');
        return c.paths
          ? loadPaths(c.paths)
          : c.source
            ? [await imageRef(c.source, '粘贴的图片')]
            : [];
      });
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
  const container = input.closest('#composer');
  container.addEventListener('dragover', (e) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      container.classList.add('drag-target');
    }
  });
  container.addEventListener('dragleave', (e) => {
    if (!container.contains(e.relatedTarget)) container.classList.remove('drag-target');
  });
  container.addEventListener('drop', (e) => {
    container.classList.remove('drag-target');
    e.preventDefault();
    const items = Array.from(e.dataTransfer.files);
    if (items.length) void insertAsync(() => files(items));
    else if (e.dataTransfer.getData('text/plain')) put([e.dataTransfer.getData('text/plain')]);
  });
  document.addEventListener('selectionchange', () => {
    const sel = getSelection();
    if (sel.rangeCount && input.contains(sel.anchorNode) && input.contains(sel.focusNode))
      anchor = sel.getRangeAt(0).cloneRange();
  });
  input.oninput = (e) => {
    changed();
    if (e.isComposing) return;
    const r = range();
    const match =
      r.collapsed &&
      r.startContainer.nodeType === 3 &&
      r.startContainer.textContent.slice(0, r.startOffset).match(/(?:^|\s)\/([^\s/]*)$/);
    if (match) {
      const lookup = r.cloneRange();
      lookup.setStart(r.startContainer, r.startOffset - match[1].length - 1);
      slash = { range: lookup, filter: match[1] };
      show(true);
    } else hide();
  };
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || menu.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      hide();
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      menu.querySelector('button')?.focus();
    }
  });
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
    set,
    chip,
    hide,
    get pending() {
      return pending;
    },
  };
}
