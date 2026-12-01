// Runs only inside the opaque, script-only sandbox of a local report preview.
let sequence = 0;
window.addEventListener('message',async ({source,data,ports})=>{
  const port = ports[0];
  if (source !== parent || !port || typeof data !== 'string') return;
  try {
    mermaid.initialize({startOnLoad:false,securityLevel:'strict',suppressErrorRendering:true,theme:'neutral',
      maxTextSize:50000,maxEdges:500, flowchart:{htmlLabels:false},htmlLabels:false});
    const {svg} = await mermaid.render('diagram'+(++sequence),data);
    const viewBox = new DOMParser().parseFromString(svg,'image/svg+xml').documentElement.getAttribute('viewBox');
    port.postMessage({svg,width:Number(viewBox?.trim().split(/\s+/)[2])});
  } catch { port.postMessage({}); }
  finally { port.close(); }
});
