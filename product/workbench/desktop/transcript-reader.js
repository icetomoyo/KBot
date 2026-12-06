import {focusHeaderAction} from './header-actions.js';

// Keep the reader's position relative to a message even when a preceding reply folds.
export function transcriptReader(thread, saveSize) {
  const get = id => document.getElementById(id);
  const atEnd = () => thread.scrollHeight - thread.clientHeight - thread.scrollTop <= 2;
  let following = true, lastTop = thread.scrollTop;
  const selection = () => {
    const s = window.getSelection();
    return s?.rangeCount && !s.isCollapsed && thread.contains(s.anchorNode) && thread.contains(s.focusNode) ? s : null;
  };
  function syncLatest() {
    thread.classList.toggle('follow-latest', following);
    get('goLatest').hidden = atEnd();
  }
  function pinBottom() {
    thread.scrollTop = thread.scrollHeight;
    lastTop = thread.scrollTop;
    syncLatest();
  }
  let pendingFrame = 0;
  function followLatest() {
    following = true;
    pinBottom();
    // Sibling panels and the composer can finish layout after the transcript render.
    if (!pendingFrame) pendingFrame = requestAnimationFrame(() => {
      pendingFrame = 0;
      settle();
    });
  }
  function holdPosition() {
    following = false;
    lastTop = thread.scrollTop;
    syncLatest();
  }
  function trackScroll() {
    const top = thread.scrollTop;
    if (top !== lastTop) {
      if (atEnd()) following = true;
      else if (top < lastTop) following = false;
      lastTop = top;
    }
    syncLatest();
  }
  thread.addEventListener('scroll',settle,{passive:true});
  get('goLatest').onclick = followLatest;
  // Message layout and the available viewport can change independently of a render.
  function settle() {
    if (!thread.clientHeight) return;
    trackScroll();
    if (following && !selection() && !atEnd()) pinBottom();
  }
  const resizeObserver = new ResizeObserver(settle);
  resizeObserver.observe(thread);
  resizeObserver.observe(get('threadContent'));
  function point(node,offset) {
    const body = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.message-body, .guidance-record');
    const row = body?.closest('.message');
    if (!row) return;
    const r = document.createRange();
    r.selectNodeContents(body); r.setEnd(node,offset);
    return {row:row.dataset.seq, note:body.dataset.noteSeq, actor:row.dataset.actor, node, offset, chars:r.toString().length};
  }
  function resolve(p) {
    if (p.node.isConnected) return [p.node,p.offset];
    const row = p.row ? thread.querySelector('[data-seq="'+p.row+'"]')
      : thread.querySelector('#delta') || [...thread.querySelectorAll('.message[data-seq]')].at(-1);
    const body = p.note ? thread.querySelector('.guidance-record[data-note-seq="'+p.note+'"]') : row?.querySelector('.message-body');
    if (!body || (!p.note && p.actor && row.dataset.actor !== p.actor)) return;
    const walker = document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
    let n, offset = p.chars;
    while ((n = walker.nextNode())) {
      if (offset <= n.length) return [n,offset];
      offset -= n.length;
    }
  }
  function capture() {
    trackScroll();
    if (following && !selection()) return {follow:true};
    const s = selection(), top = thread.getBoundingClientRect().top;
    const row = [...thread.querySelectorAll('.message')].find(el=>el.getBoundingClientRect().bottom > top);
    const paragraph = row && [...row.querySelectorAll('.message-body :is(p,li,pre,tr,h1,h2,h3)')].find(el=>el.getBoundingClientRect().bottom > top);
    const anchor = paragraph || row;
    const selectionTop = s?.getRangeAt(0).getBoundingClientRect().top;
    return {seq:row?.dataset.seq, anchor, top:anchor?.getBoundingClientRect().top,
      selectionTop:selectionTop >= top && selectionTop < thread.getBoundingClientRect().bottom ? selectionTop : undefined,
      ends:s && [point(s.anchorNode,s.anchorOffset), point(s.focusNode,s.focusOffset)]};
  }
  function restore(saved) {
    let pinnedSelection = false;
    if (saved?.ends?.every(Boolean)) {
      const [a,b] = saved.ends.map(resolve);
      if (a && b) {
        const s = window.getSelection();
        s.setBaseAndExtent(...a,...b);
        if (saved.selectionTop !== undefined) {
          thread.scrollTop += s.getRangeAt(0).getBoundingClientRect().top - saved.selectionTop;
          pinnedSelection = true;
        }
      }
    }
    if (!saved || saved.follow) { followLatest(); return; }
    if (!pinnedSelection && saved.anchor?.isConnected) {
      thread.scrollTop += saved.anchor.getBoundingClientRect().top - saved.top;
    } else if (!pinnedSelection && saved.seq && saved.anchor?.dataset.seq === saved.seq) {
      const row = thread.querySelector('[data-seq="'+saved.seq+'"]');
      if (row) thread.scrollTop += row.getBoundingClientRect().top - saved.top;
    }
    lastTop = thread.scrollTop;
    syncLatest();
  }
  const size = get('readerSize');
  function resize(value) {
    const saved = capture();
    size.value = ['14','15','18'].includes(value) ? value : '15';
    thread.style.setProperty('--reading-size',size.value+'px');
    restore(saved);
  }
  size.onchange = () => { resize(size.value); saveSize(size.value); };

  const bar = get('chatFind'), query = get('chatQuery');
  let hits = [], index = 0;
  function paint(reveal) {
    const hit = hits[index];
    CSS.highlights.delete('chat-hit');
    if (hit) {
      CSS.highlights.set('chat-hit',new Highlight(hit));
      let element = hit.startContainer.parentElement;
      for (let p = element; p && p !== thread; p = p.parentElement)
        if (p.tagName === 'DETAILS' && !p.open) p.open = true;
      if (reveal) {
        element.closest('.table-detail-body section[hidden]')?.dispatchEvent(new Event('reveal-table-value'));
        const rect = hit.getBoundingClientRect();
        thread.scrollTop += rect.top - thread.getBoundingClientRect().top - thread.clientHeight / 2;
        holdPosition();
      }
    }
    get('findCount').textContent = !query.value ? '' : hit ? (index+1)+' / '+hits.length : '无匹配';
    get('prevMatch').disabled = get('nextMatch').disabled = hits.length < 2;
  }
  function search(reveal = false) {
    if (bar.hidden) return;
    const term = query.value;
    const literal = term.replace(/[.*+?^\${}()|[\]\\]/g,'\\$&');
    hits = [];
    if (term) for (const area of thread.querySelectorAll('.message-body, .worklog, .guidance-record p')) {
      // Search inline formatting as continuous prose, keeping block boundaries distinct.
      const walker = document.createTreeWalker(area,NodeFilter.SHOW_TEXT);
      const groups = new Map();
      let n;
      while ((n = walker.nextNode())) {
        if (n.parentElement.closest('button,kbot-avatar,.table-preview,.table-detail-heading,.table-detail-actions')) continue;
        const block = n.parentElement.closest('.table-value,p,li,summary,pre,td,th,h1,h2,h3,h4,h5,h6') || area;
        if (!groups.has(block)) groups.set(block,[]);
        groups.get(block).push(n);
      }
      for (const nodes of groups.values()) {
        const text = nodes.map(n=>n.data).join('');
        // Unicode regex returns offsets into the original text even for case folds.
        for (const match of text.matchAll(new RegExp(literal,'giu'))) {
          const range = document.createRange();
          let start = match.index, end = start + match[0].length;
          for (const node of nodes) {
            if (start >= 0 && start < node.length) range.setStart(node,start);
            if (end <= node.length) { range.setEnd(node,end); break; }
            start -= node.length; end -= node.length;
          }
          hits.push(range);
        }
      }
    }
    index = Math.min(index, Math.max(0,hits.length-1));
    paint(reveal);
  }
  function close() {
    bar.hidden = true; query.value = ''; hits = []; index = 0; CSS.highlights.delete('chat-hit');
  }
  function open() {
    get('readingMenu').hidePopover(); bar.hidden = false; query.focus(); query.select(); search(true);
  }
  function next(delta) { if (hits.length) { index=(index+delta+hits.length)%hits.length; paint(true); } }
  get('findInChat').onclick = open;
  get('closeFind').onclick = () => { close(); focusHeaderAction(get('readMenu')); };
  get('nextMatch').onclick = () => next(1); get('prevMatch').onclick = () => next(-1);
  query.oninput = () => { index=0; search(true); };
  query.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); next(e.shiftKey ? -1 : 1); }
  };
  document.addEventListener('keydown',e=>{
    if (get('workspace').hidden || document.querySelector('dialog[open]')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); open(); }
    if (e.key === 'Escape' && !bar.hidden) {
      e.preventDefault(); e.stopImmediatePropagation(); close(); focusHeaderAction(get('readMenu'));
    }
  },true);
  return { capture, restore, search, close, followLatest, holdPosition, setSize(value) { if (size.value !== value) resize(value); } };
}
