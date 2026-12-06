// Keep the editable copy while switching views. Each write carries the epoch from
// its original conversation, so a delayed timer cannot undo a send or clear.
export function composerDrafts(call,notice) {
  const entries=new Map(),pending=new Map(),submissions=new Map(),inFlight=new Set();
  let timer;
  function restore(chat,saved) {
    let entry=entries.get(chat.id);
    if(entry && entry.epoch>=chat.draftEpoch)return entry;
    entry={parts:saved?.parts || [],speaker:saved?.speaker || '',epoch:chat.draftEpoch};
    entries.set(chat.id,entry);
    if(saved?.omittedImages)notice(saved.omittedImages+' 张图片超出草稿的 4 MB 上限，请重新添加。');
    return entry;
  }
  function update(chat,parts,speaker) {
    const prior=entries.get(chat);
    if(!prior || (prior.speaker===speaker && prior.parts.length===parts.length &&
      prior.parts.every((p,i)=>p===parts[i])))return;
    const entry={parts,speaker,epoch:prior.epoch};
    entries.set(chat,entry);
    pending.set(chat,entry);
    clearTimeout(timer);
    timer=setTimeout(()=>flush().catch(e=>notice(e.message)),300);
  }
  async function flush() {
    clearTimeout(timer);
    for(const [chat,entry] of pending) {
      pending.delete(chat);
      const submitted=submissions.get(chat);
      const saved=submitted && entry!==submitted ? restoreInput(submitted,entry) : entry;
      const write=call('saveDraft',{chat,...saved}).catch(error=>{
        if(entries.get(chat)===entry)pending.set(chat,entry);
        throw error;
      }).finally(()=>inFlight.delete(write));
      inFlight.add(write);
    }
    await Promise.all(inFlight);
  }
  function forget(chat) {
    pending.delete(chat);
    entries.delete(chat);
    submissions.delete(chat);
  }
  function beginSend(chat) {
    const submitted=entries.get(chat);
    submissions.set(chat,submitted);
    entries.set(chat,{parts:[],speaker:'',epoch:submitted.epoch});
    return submitted;
  }
  function restoreInput(submitted,next) {
    const parts=next.parts.length ? [...submitted.parts,'\n',...next.parts] : submitted.parts;
    return {...submitted,parts};
  }
  function finishSend(chat,submitted,accepted) {
    if(submissions.get(chat)!==submitted)return;
    const next=entries.get(chat);
    const draft=accepted ? next : restoreInput(submitted,next);
    forget(chat);
    entries.set(chat,{parts:[],speaker:'',epoch:accepted ? submitted.epoch+1 : submitted.epoch});
    update(chat,draft.parts,draft.speaker);
  }
  return {get:id=>entries.get(id),restore,update,flush,forget,beginSend,finishSend};
}
