import MarkdownIt from './vendor/markdown-it.mjs';
import createPurifier from './vendor/purify.mjs';
import { webLink } from './web-link.mjs';

const md = new MarkdownIt({ html: true, linkify: true, breaks: true });
const tags = ('p br hr h1 h2 h3 h4 h5 h6 strong b em i u s del ins mark sub sup kbd samp code pre blockquote ' +
  'ol ul li table caption thead tbody tfoot tr th td a details summary dl dt dd div span section article figure figcaption small').split(' ');
const options = {
  ALLOWED_TAGS: tags,
  ALLOWED_ATTR: ['href', 'title', 'start', 'align', 'open', 'colspan', 'rowspan'],
  ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, RETURN_DOM_FRAGMENT: true,
};
const escape = md.utils.escapeHtml;
md.renderer.rules.image = (tokens, i) => {
  const token = tokens[i];
  const label = escape(token.content || '图片');
  const url = webLink(token.attrGet('src'));
  return url ? '<a href="' + escape(url) + '">图片 · ' + label + '</a>' : label;
};
md.renderer.rules.fence = (tokens, i) => {
  const token = tokens[i], lang = token.info.trim().split(/\s+/)[0];
  return '<pre><code' + (lang ? ' title="' + escape(lang.slice(0, 40)) + '"' : '') + '>' +
    escape(token.content) + '</code></pre>\n';
};
for (const type of ['th_open', 'td_open']) md.renderer.rules[type] = (tokens, i) => {
  const token = tokens[i], align = token.attrGet('style')?.match(/^text-align:(left|right|center)$/)?.[1];
  return '<' + token.tag + (align ? ' align="' + align + '"' : '') + '>';
};

export function createRichRenderer(win) {
  const purifier = createPurifier(win);
  const doc = win.document;
  return (text, { html = false } = {}) => {
    const fragment = purifier.sanitize(html ? text : md.render(text), options);
    for (const link of fragment.querySelectorAll('a')) {
      const href = webLink(link.getAttribute('href'));
      if (!href) { link.replaceWith(...link.childNodes); continue; }
      link.href = href;
      link.title = href;
      link.rel = 'noreferrer noopener';
    }
    for (const cell of fragment.querySelectorAll('[align]')) {
      const align = cell.getAttribute('align').toLowerCase();
      cell.removeAttribute('align');
      if (cell.matches('td,th') && ['left','right','center'].includes(align)) cell.style.textAlign = align;
    }
    for (const pre of fragment.querySelectorAll('pre')) {
      const box = doc.createElement('div'), button = doc.createElement('button');
      box.className = 'code-block';
      const label = doc.createElement('small');
      label.textContent = pre.firstElementChild?.getAttribute('title') || '代码';
      button.className = 'copy-code'; button.type = 'button'; button.textContent = '复制代码';
      pre.replaceWith(box); box.append(label, button, pre);
    }
    for (const li of fragment.querySelectorAll('li')) {
      const node = (li.firstElementChild?.matches('p') ? li.firstElementChild : li).firstChild;
      const match = node?.nodeType === 3 && node.data.match(/^\[([ xX])\]\s+/);
      if (!match) continue;
      node.deleteData(0, match[0].length);
      const marker = doc.createElement('span');
      const checked = match[1] !== ' ';
      marker.textContent = checked ? '☑ ' : '☐ ';
      marker.setAttribute('aria-label', checked ? '已完成' : '待完成');
      li.classList.add('task-item'); node.before(marker);
    }
    return fragment;
  };
}
