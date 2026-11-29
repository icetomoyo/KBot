import MarkdownIt from '../node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs';

const md = new MarkdownIt({ html: false, linkify: false, breaks: true });
// Links remain readable and inert. Remote images must not issue requests from a chat.
md.disable('image');
md.renderer.rules.link_open = () => '<span class="link-label">';
md.renderer.rules.link_close = () => '</span>';
function codeBlock(tokens, index) {
  return (
    '<div class="code-block"><button type="button" class="copy-code">复制代码</button><pre><code>' +
    md.utils.escapeHtml(tokens[index].content) +
    '</code></pre></div>\n'
  );
}
md.renderer.rules.fence = md.renderer.rules.code_block = codeBlock;
export const renderMarkdown = (text) => md.render(text);
