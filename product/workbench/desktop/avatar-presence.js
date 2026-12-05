// Only the foreground, idle private portrait is bound. Work or navigation releases it.
export function avatarPresence({random=Math.random}={}) {
  let face, idleTimer, reactionTimer, pose, quietSince, lastIdleAct, frozen=false, composing=false;

  function animate(playing) {
    if (frozen===!playing) return;
    frozen=!playing;
    face?.update({playing});
  }
  function clear() {
    clearTimeout(idleTimer);
    clearTimeout(reactionTimer);
    animate(true);
    if (pose) face?.clearExpression();
    pose=undefined;
  }
  function poseAs(state) {
    animate(true);
    if (pose!==state) face?.setExpression(state,{duration:Infinity});
    pose=state;
  }
  function scheduleIdle(delay) {
    idleTimer=setTimeout(idle,delay);
  }
  function idle() {
    if (!face) return;
    const age=Date.now()-quietSince;
    clear();
    if (age>=300000) {poseAs('sleeping');return;}
    if (age>=180000) {
      poseAs('drowsy');
      reactionTimer=setTimeout(()=>{clear();animate(false);scheduleIdle(Math.max(0,300000-(Date.now()-quietSince)));},1600);
      return;
    }
    const delay=Math.min(30000+random()*30000,180000-age);
    if (random()<0.75) animate(false);
    else {
      lastIdleAct=lastIdleAct==='humming'?'curious':lastIdleAct==='curious'?'humming':random()<0.5?'curious':'humming';
      poseAs(lastIdleAct);
      reactionTimer=setTimeout(()=>{face?.clearExpression();pose=undefined;animate(false);},1600);
    }
    scheduleIdle(delay);
  }
  function rest() {
    clear();
    if (face) {quietSince=Date.now();scheduleIdle(30000);}
  }
  function bind(next) {
    if (face===next) return;
    clear();
    face=next;
    composing=false;
    lastIdleAct=undefined;
    rest();
  }
  function react(state, duration=1200) {
    if (!face) return;
    clearTimeout(idleTimer);
    clearTimeout(reactionTimer);
    poseAs(state);
    if (Number.isFinite(duration)) reactionTimer=setTimeout(rest,duration);
  }
  function input(isComposing) {
    composing=!!isComposing;
    if (pose==='waking') return;
    if (pose==='sleeping' || pose==='drowsy') {
      react('waking',Infinity);
      reactionTimer=setTimeout(()=>inputAfterWake(),300);
    } else inputAfterWake();
  }
  function inputAfterWake() {react('listening',composing?Infinity:2000);}
  function drag(inside) {
    if (inside) react('uploading',Infinity);
    else if (pose==='uploading') rest();
  }
  function attention(state) {
    if (!pose || ['curious','humming','drowsy','sleeping'].includes(pose)) react(state);
  }
  return {bind,input,drag,react,attention,received(){react('receiving');},reset:rest};
}
