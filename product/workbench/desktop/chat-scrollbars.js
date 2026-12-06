// Keep the native scrollbar in charge of scrolling, selection and thumb dragging.
export function chatScrollbars(areas,readPreference){
  let revision=0;
  async function refresh(){
    const current=++revision;
    const quiet=await readPreference().catch(()=>false);
    if(revision===current)document.documentElement.classList.toggle('quiet-scrollbars',quiet);
  }
  window.addEventListener('focus',refresh);
  void refresh();
  for(const area of areas){
    let timer;
    const reveal=()=>{
      area.classList.add('scroll-input');
      clearTimeout(timer);
      timer=setTimeout(()=>area.classList.remove('scroll-input'),1000);
    };
    area.addEventListener('wheel',e=>{if(e.deltaY && !e.ctrlKey)reveal();},{passive:true});
    area.addEventListener('touchmove',reveal,{passive:true});
    area.addEventListener('focus',()=>{if(area.matches(':focus-visible'))reveal();});
    area.addEventListener('keydown',e=>{
      if(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(e.key))reveal();
    });
    area.addEventListener('pointermove',e=>{
      const edge=area.getBoundingClientRect().right-e.clientX;
      area.classList.toggle('scroll-edge',e.pointerType==='mouse' && edge>=0 && edge<=18);
    });
    area.addEventListener('pointerleave',()=>area.classList.remove('scroll-edge'));
  }
}
