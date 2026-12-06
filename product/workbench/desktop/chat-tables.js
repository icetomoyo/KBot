// Enhance completed, rectangular chat tables after they have a measurable width.
// Keep the original sanitized nodes (and links) as the full, searchable value.
let detailId = 0;
const compact = /^(?:[+#−-]?\d[\d,.]*(?:%|％)?|[—–-]|[A-Za-z][A-Za-z0-9.+-]{0,13})$/u;
const numeric = /^(?:[+#−-]?\d[\d,.]*(?:%|％)?|[—–-])$/u;

function prepareTable(table) {
  const wrap = document.createElement('div');
  wrap.className = 'chat-table-scroll';
  table.before(wrap);
  wrap.append(table);
  const headers = [...(table.tHead?.rows[0]?.cells || [])];
  const rows = [...table.tBodies].flatMap(body => [...body.rows]);
  if (!rows.length || !headers.length || table.tHead.rows.length !== 1 ||
      [...table.rows].some(row => row.cells.length !== headers.length ||
        [...row.cells].some(cell => cell.colSpan !== 1 || cell.rowSpan !== 1))) return;
  if (headers.length >= 5) wrap.classList.add('chat-table-wide');
  for (const [i, header] of headers.entries()) {
    const cells = rows.map(row => row.cells[i]);
    const values = cells.map(cell => cell.textContent.trim()).filter(Boolean);
    if (values.length && values.every(value => compact.test(value))) {
      const numbers = values.some(value => /\d/.test(value)) && values.every(value => numeric.test(value));
      for (const cell of cells) cell.classList.add('table-short');
      if (numbers) for (const cell of [header,...cells]) cell.classList.add('table-number');
    }
    const title = header.textContent.trim();
    if (title.length <= 5 || /^[A-Za-z0-9★]{1,12}$/.test(title)) header.classList.add('table-short');
    else if (headers.length >= 5) header.classList.add('table-word-heading');
  }
  return {headers,rows};
}

function syncOverflow(wrap) {
  if (wrap.scrollWidth > wrap.clientWidth+1) {
    wrap.tabIndex = 0;
    wrap.setAttribute('role','region');
    wrap.setAttribute('aria-label','可横向滚动的表格');
  } else {
    wrap.removeAttribute('tabindex');
    wrap.removeAttribute('role');
    wrap.removeAttribute('aria-label');
  }
}

// Document previews keep every cell expanded for reading, finding and copying.
export function previewTables() {
  const observer = new ResizeObserver(entries => {
    for (const {target} of entries) syncOverflow(target.closest('.chat-table-scroll'));
  });
  return {
    reset: () => observer.disconnect(),
    prepare(body) {
      observer.disconnect();
      for (const table of body.querySelectorAll('table')) {
        const layout = prepareTable(table);
        for (const row of layout?.rows || []) {
          for (const cell of row.cells) {
            if (compact.test(cell.textContent.trim())) cell.classList.add('table-short');
          }
        }
        observer.observe(table.parentElement);
        observer.observe(table);
      }
    }
  };
}

function bindTable(table) {
  const layout = prepareTable(table);
  if (!layout) return;
  const {headers,rows} = layout;
  const measurements = [];
  for (const [index,row] of rows.entries()) {
    row.classList.toggle('table-stripe',index % 2 === 1);
    const entries = [];
    let details, panel, headClose, actions, compareLabel, compare, last;
    function reveal(item) {
      if (!compare.checked) for (const other of entries) other.expanded = false;
      item.expanded = true;
      last = item;
      update();
    }
    function update() {
      const count = entries.filter(e => e.expanded).length;
      for (const item of entries) {
        item.section.hidden = !item.expanded;
        item.button.setAttribute('aria-expanded',String(item.expanded));
        item.button.textContent = (item.expanded ? '收起' : '展开') + item.label;
        item.cell.classList.toggle('table-selected',item.expanded);
      }
      details.hidden = !count;
      headClose.hidden = count < 2;
      headClose.textContent = '全部收起（' + count + '）';
      compareLabel.hidden = entries.length < 2;
    }
    function closeRow() {
      for (const item of entries) item.expanded = false;
      update();
      const button = (entries.includes(last) ? last : entries[0]).button;
      button.focus({preventScroll:true});
      const rect = button.getBoundingClientRect();
      const viewport = table.closest('#thread').getBoundingClientRect();
      if (rect.bottom < viewport.top || rect.top > viewport.bottom) {
        button.scrollIntoView({block:'nearest',inline:'nearest'});
      }
    }
    function closeButton() {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'table-close';
      button.setAttribute('aria-controls', details.id);
      button.onclick = closeRow;
      return button;
    }
    function ensurePanel() {
      if (panel) return;
      details = document.createElement('tr');
      details.className = 'table-details';
      details.id = 'chat-table-row-' + ++detailId;
      const cell = details.insertCell();
      cell.colSpan = headers.length;
      panel = document.createElement('div');
      panel.className = 'table-detail-body';
      cell.append(panel);
      actions = document.createElement('div');
      actions.className = 'table-detail-actions';
      compare = document.createElement('input');
      compare.type = 'checkbox';
      compare.onchange = () => {
        if (!compare.checked) {
          const keep = entries.includes(last) && last.expanded ? last : entries.find(item => item.expanded);
          if (keep) reveal(keep);
        }
      };
      compareLabel = document.createElement('label');
      compareLabel.append(compare, '多项对照');
      const footClose = closeButton();
      footClose.textContent = '收起本行详情';
      actions.append(compareLabel, footClose);
      panel.append(actions);
      headClose = closeButton();
      row.cells[0].append(headClose);
      row.after(details);
    }
    for (const [col,cell] of [...row.cells].entries()) {
      if (cell.classList.contains('table-short') || !cell.textContent.trim() ||
          [...cell.querySelectorAll('*')].some(el => !el.matches('a,em,i,b,strong,code,span,br,del,s,mark,sub,sup'))) continue;
      const original = document.createElement('div');
      original.className = 'table-value';
      original.append(...cell.childNodes);
      cell.append(original);
      let item;
      measurements.push(lineHeight => {
        const measured = item ? item.preview : original;
        if (measured.scrollHeight > lineHeight * 4 + 1) {
          if (item) return;
          ensurePanel();
          const section = document.createElement('section');
          const heading = document.createElement('strong');
          const label = headers[col].textContent.trim() || '第 '+(col+1)+' 列';
          section.id = 'chat-table-field-' + ++detailId;
          section.setAttribute('aria-label', label);
          heading.className = 'table-detail-heading';
          heading.textContent = label;
          const preview = document.createElement('div');
          preview.className = 'table-value table-preview';
          preview.innerText = original.innerText;
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'table-expand';
          button.setAttribute('aria-controls',section.id);
          original.replaceWith(preview,button);
          section.append(heading,original);
          const next = entries.find(e=>e.col>col);
          panel.insertBefore(section,next?.section || actions);
          item = {cell,col,label,preview,button,section,expanded:false};
          entries.splice(next ? entries.indexOf(next) : entries.length,0,item);
          button.onclick = () => {
            if (!item.expanded) return reveal(item);
            item.expanded = false;
            last = item;
            update();
          };
          section.addEventListener('reveal-table-value', () => reveal(item));
          update();
        } else if (item) {
          entries.splice(entries.indexOf(item),1);
          item.preview.replaceWith(original);
          item.button.remove();
          item.section.remove();
          item = null;
          update();
          if (!entries.length) {
            details.remove();
            headClose.remove();
            panel = null;
          }
        }
      });
    }
  }
  return () => {
    const line = parseFloat(getComputedStyle(table).lineHeight);
    for (const measure of measurements) measure(line);
  };
}

export function chatTables(thread) {
  const tables = new WeakMap();
  function sync() {
    if (!thread.clientWidth) return;
    const padding = parseFloat(getComputedStyle(thread).paddingRight);
    thread.style.setProperty('--table-extra',Math.min(200,Math.max(0,padding-16))+'px');
    for (const table of thread.querySelectorAll('.message[data-seq]:not(.mine):not(.system) .message-body > table, .message[data-seq] .message-body > .chat-table-scroll > table')) {
      let state = tables.get(table);
      if (!state) {
        state = {measure:bindTable(table)};
        tables.set(table,state);
      }
      const wrap = table.parentElement;
      const size = wrap.clientWidth + '/' + getComputedStyle(table).lineHeight;
      if (state.size === size || !wrap.clientWidth) continue;
      state.size = size;
      state.measure?.();
      syncOverflow(wrap);
    }
  }
  new ResizeObserver(sync).observe(thread);
  document.getElementById('readerSize').addEventListener('change',sync);
  return sync;
}
