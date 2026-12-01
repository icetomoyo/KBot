// The frame has no app bridge or shared origin. Its SVG is displayed as an inert image.
export async function enhanceReport(body) {
  const formulas = [...body.querySelectorAll('code[title^="tex-"]')].filter(el=>!el.closest('pre'));
  if (formulas.length) {
    try {
      const {default:katex} = await import('./vendor/katex/katex.mjs');
      for (const el of formulas) {
        if (!el.isConnected) return;
        try {
          const span = document.createElement('span');
          katex.render(el.textContent,span,{displayMode:el.title==='tex-block',trust:false,maxExpand:500,throwOnError:true});
          el.replaceWith(span);
        } catch { el.title = '公式源码'; }
      }
    } catch { /* Keep readable TeX when the renderer is unavailable. */ }
  }
  const blocks = [...body.querySelectorAll('.code-block')].filter(box=>box.querySelector('pre > code')?.title.toLowerCase()==='mermaid');
  if (!blocks.length) return;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox','allow-scripts'); frame.tabIndex = -1; frame.setAttribute('aria-hidden','true');
  frame.className = 'diagram-worker'; frame.src = 'vendor/report-diagram.html';
  const loaded = new Promise(resolve=>{frame.onload=resolve;});
  const closed = new AbortController();
  const dialog = body.closest('dialog');
  const stop = () => closed.abort();
  dialog.addEventListener('close',stop,{once:true});
  body.append(frame);
  try {
    await Promise.race([loaded, new Promise(resolve=>closed.signal.addEventListener('abort',resolve,{once:true}))]);
    for (const box of blocks.slice(0,16)) {
      if (!box.isConnected || closed.signal.aborted) break;
      const src = box.querySelector('code').textContent;
      if (src.length > 50000) continue;
      const {port1,port2} = new MessageChannel();
      const diagram = await new Promise(resolve=>{
        const end = value => { clearTimeout(timer); closed.signal.removeEventListener('abort',cancel); port1.close(); resolve(value); };
        const cancel = () => end(null);
        const timer = setTimeout(cancel,8000);
        closed.signal.addEventListener('abort',cancel,{once:true});
        port1.onmessage = e => end(e.data);
        frame.contentWindow.postMessage(src,'*',[port2]);
      });
      if (!box.isConnected || closed.signal.aborted) break;
      if (!diagram?.svg) { box.querySelector('small').textContent = '图表未能绘制 · Mermaid 源码'; continue; }
      const figure = document.createElement('figure'), img = document.createElement('img');
      img.alt = 'Mermaid 图表'; img.src = 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(diagram.svg);
      if (Number.isFinite(diagram.width) && diagram.width > 0) img.width = Math.ceil(diagram.width);
      const source = document.createElement('details'), title = document.createElement('summary');
      title.textContent = '查看图表源码'; box.replaceWith(figure); source.append(title,box); figure.append(img,source);
    }
  } finally { frame.remove(); dialog.removeEventListener('close',stop); }
}
